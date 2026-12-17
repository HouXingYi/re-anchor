package io.reanchor.server.ai.client;

import static io.reanchor.server.common.json.Json.parse;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.Set;
import java.util.function.Consumer;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 【外部服务客户端层 / HTTP Client】封装与下游 AI Agent 服务（{@code reanchor.agent-url}）的所有 HTTP 通信。
 *
 * <p>面向前端工程师的后端网络调用工程要点：
 * <ol>
 *   <li><strong>显式超时控制</strong>：同时配置连接超时（2s）、健康探测超时（2s）与推理读取超时（90s），
 *       杜绝下游挂死导致后端工作线程永久阻塞；</li>
 *   <li><strong>严格错误翻译与脱敏</strong>：绝不把下游 Agent 返回的原始报错文本、提示词或页面数据直接透传到客户端响应体，
 *       统一按状态码映射为稳定的机器错误码（{@code TOO_LARGE}、{@code INVALID_EVIDENCE}、{@code AI_TIMEOUT}、{@code AI_UNAVAILABLE}、{@code AI_INVALID}）；</li>
 *   <li><strong>白名单诊断头透传</strong>：仅在抛出错误或返回结果之前，把经 Base64Url + JSON 对象格式严格验证的唯一
 *       {@code X-RA-Trace} 响应头交给回调 {@code onTrace}，绝不盲目透传任意上游响应头（防止内部私有头泄漏）。</li>
 * </ol>
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：{@code HealthApi.capabilities}（探测 AI 模式）、{@code AnalysisApi.analyze}（发起推理请求）；</li>
 *   <li>下游依赖：JDK 标准库 {@link HttpClient}（线程安全，整个应用复用同一个客户端实例及其连接池）。</li>
 * </ul>
 */
@Component
public class AgentClient {
    /** 允许有条件透传给桌面端的诊断追踪头名称（内容为 Base64Url 编码的 JSON 对象）。 */
    public static final String TRACE_HEADER = "X-RA-Trace";

    /** 诊断头最大字符长度（5 KiB），防止上游异常超长头导致响应头溢出。 */
    private static final int MAX_TRACE_CHARS = 5 * 1024;

    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(2);
    private static final Duration HEALTH_TIMEOUT = Duration.ofSeconds(2);
    private static final Duration ANALYSIS_TIMEOUT = Duration.ofSeconds(90);

    private final URI url;

    /** 复用单例 HTTP/1.1 客户端（本地或内网反向代理调用使用 HTTP/1.1 兼容性最稳妥，避免 h2c 升级问题）。 */
    private final HttpClient client = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(CONNECT_TIMEOUT)
            .build();

    public AgentClient(@Value("${reanchor.agent-url}") String base) {
        this.url = URI.create(base);
    }

    /**
     * 探测下游 AI Agent 服务的运行模式（{@code "fixture"} 本地桩模式 / {@code "external"} 外部大模型模式 / {@code "off"} 离线不可用）。
     * 任何连接失败、超时或响应异常都会静默降级返回 {@code "off"}，不影响主服务正常使用。
     */
    public String mode() {
        try {
            var request = HttpRequest.newBuilder(url.resolve("/health"))
                    .timeout(HEALTH_TIMEOUT)
                    .GET()
                    .build();
            var response = client.send(request, HttpResponse.BodyHandlers.ofString());
            var mode = parse(response.body()).path("mode").asText();
            return response.statusCode() == 200 && Set.of("fixture", "external").contains(mode) ? mode : "off";
        } catch (Exception e) {
            return "off";
        }
    }

    /**
     * 调用下游 {@code POST /analyze} 执行配置建议推理。
     *
     * @param input   已校验大小的 UTF-8 JSON 请求体字节数组
     * @param onTrace 合法诊断头回调（仅当上游返回恰好 1 个且格式合规的 {@code X-RA-Trace} 头时触发）
     * @return 下游返回的 JSON 对象结果
     */
    public ObjectNode analyze(byte[] input, Consumer<String> onTrace) {
        var request = HttpRequest.newBuilder(url.resolve("/analyze"))
                .timeout(ANALYSIS_TIMEOUT)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(input))
                .build();
        HttpResponse<String> response;
        try {
            response = client.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (HttpTimeoutException e) {
            throw new Problem(503, "AI_TIMEOUT", "模型调用超时，结果未知");
        } catch (InterruptedException e) {
            // Java 并发最佳实践：捕获 InterruptedException 后必须恢复当前线程的中断标志，避免吞掉停机/取消信号
            Thread.currentThread().interrupt();
            throw new Problem(503, "AI_UNAVAILABLE", "分析已中断");
        } catch (java.io.IOException e) {
            throw new Problem(503, "AI_UNAVAILABLE", "分析服务不可用");
        }

        // 先在翻译错误状态码之前回调透传诊断头，保证即便本次推理报错（如 422/503/504），客户端依然能拿到 trace 排查问题；
        // 同时绝不复制其他任意上游响应头（例如 X-Agent-Only）。
        var traces = response.headers().allValues(TRACE_HEADER);
        if (traces.size() == 1 && validTrace(traces.getFirst())) onTrace.accept(traces.getFirst());

        if (response.statusCode() == 413) throw new Problem(413, "TOO_LARGE", "分析内容超过模型服务限制");
        if (response.statusCode() == 422) throw new Problem(422, "INVALID_EVIDENCE", "上下文无效");
        if (response.statusCode() != 200)
            throw new Problem(503, response.statusCode() == 504 ? "AI_TIMEOUT" : "AI_UNAVAILABLE", "分析服务不可用");
        try {
            if (parse(response.body()) instanceof ObjectNode result) return result;
        } catch (IllegalStateException invalid) {
            // 故意忽略解析异常详情：绝不在返回给客户端的错误体中泄露原始页面或模型输出片段
        }
        throw new Problem(503, "AI_INVALID", "分析服务返回格式异常");
    }

    /**
     * 校验上游 {@code X-RA-Trace} 头：非空、长度不超过 5 KiB、可按 Base64Url 解码且内容必须是合法 JSON 对象。
     * 损坏或恶意的诊断头会被静默丢弃，不影响正常的推理响应。
     */
    private static boolean validTrace(String value) {
        if (value.isEmpty() || value.length() > MAX_TRACE_CHARS) return false;
        try {
            var decoded = Base64.getUrlDecoder().decode(value);
            return parse(new String(decoded, StandardCharsets.UTF_8)) instanceof ObjectNode;
        } catch (IllegalArgumentException | IllegalStateException invalid) {
            return false;
        }
    }
}
