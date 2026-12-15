package io.reanchor.server.ai;

import static io.reanchor.server.infra.Json.parse;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Problem;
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

@Component
public class AgentClient {
    static final String TRACE_HEADER = "X-RA-Trace";
    private static final int MAX_TRACE_CHARS = 5 * 1024;
    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(2);
    private static final Duration HEALTH_TIMEOUT = Duration.ofSeconds(2);
    private static final Duration ANALYSIS_TIMEOUT = Duration.ofSeconds(90);
    private final URI url;
    private final HttpClient client = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(CONNECT_TIMEOUT)
            .build();

    public AgentClient(@Value("${reanchor.agent-url}") String base) {
        this.url = URI.create(base);
    }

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
            Thread.currentThread().interrupt();
            throw new Problem(503, "AI_UNAVAILABLE", "分析已中断");
        } catch (java.io.IOException e) {
            throw new Problem(503, "AI_UNAVAILABLE", "分析服务不可用");
        }
        // Propagate diagnostics before translating error statuses. Never copy arbitrary upstream headers.
        var traces = response.headers().allValues(TRACE_HEADER);
        if (traces.size() == 1 && validTrace(traces.getFirst())) onTrace.accept(traces.getFirst());
        if (response.statusCode() == 413) throw new Problem(413, "TOO_LARGE", "分析内容超过模型服务限制");
        if (response.statusCode() == 422) throw new Problem(422, "INVALID_EVIDENCE", "上下文无效");
        if (response.statusCode() != 200)
            throw new Problem(503, response.statusCode() == 504 ? "AI_TIMEOUT" : "AI_UNAVAILABLE", "分析服务不可用");
        try {
            if (parse(response.body()) instanceof ObjectNode result) return result;
        } catch (IllegalStateException invalid) {
            // Never propagate raw page or model data in a browser error response.
        }
        throw new Problem(503, "AI_INVALID", "分析服务返回格式异常");
    }

    private static boolean validTrace(String value) {
        if (value.isEmpty() || value.length() > MAX_TRACE_CHARS) return false;
        try {
            var decoded = Base64.getUrlDecoder().decode(value);
            return parse(new String(decoded, StandardCharsets.UTF_8)) instanceof ObjectNode;
        } catch (IllegalArgumentException | IllegalStateException invalid) {
            // Broken diagnostics must not affect the original response.
            return false;
        }
    }
}
