package io.reanchor.server.ai;

import static io.reanchor.server.common.json.Json.bytes;
import static io.reanchor.server.common.json.Json.id;
import static io.reanchor.server.common.json.Json.parse;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.sun.net.httpserver.HttpServer;
import io.reanchor.server.ai.client.AgentClient;
import io.reanchor.server.ai.controller.AnalysisApi;
import io.reanchor.server.common.web.Errors;
import io.reanchor.server.common.web.HttpBoundary;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 【独立切片测试 / AI 代理与诊断头安全透传】使用 {@code MockMvcBuilders.standaloneSetup} 组装
 * {@link HttpBoundary} → {@link AnalysisApi} → {@link AgentClient} → {@link Errors}，
 * 搭配 JDK 内置本地桩 {@link HttpServer}，无需启动 Spring 全容器或数据库即可高速验证 AI 代理边界。
 */
class AnalysisTraceTest {
    private static final String TRACE = "X-RA-Trace";
    private static final String VALID = encode("{\"requestId\":\"provider-1\",\"content\":\"视频点赞\"}");
    private static final String ANSWER = "{\"status\":\"update\",\"source\":\"external\"}";
    private HttpServer agent;
    private MockMvc mvc;

    @BeforeEach
    void start() throws IOException {
        agent = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var client = new AgentClient("http://127.0.0.1:" + agent.getAddress().getPort());
        mvc = MockMvcBuilders.standaloneSetup(new AnalysisApi(client))
                .setControllerAdvice(new Errors())
                .addFilters(new HttpBoundary())
                .build();
        agent.start();
    }

    @AfterEach
    void stop() {
        agent.stop(0);
    }

    private static String encode(String input) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes(input));
    }

    /** 构造模拟下游 Agent 响应并通过 MockMvc 发起请求，同时断言 {@code X-Request-Id} 保留且私有头 {@code X-Agent-Only} 被过滤。 */
    private MockHttpServletResponse analyze(int status, String body, String... traces) throws Exception {
        agent.createContext("/analyze", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                for (String trace : traces) exchange.getResponseHeaders().add(TRACE, trace);
                exchange.getResponseHeaders().set("X-Agent-Only", "private");
                var response = bytes(body);
                exchange.sendResponseHeaders(status, response.length);
                exchange.getResponseBody().write(response);
            }
        });
        var result = mvc.perform(post("/api/v1/analyze")
                        .header("X-ReAnchor-Client", "re-anchor-electron")
                        .header("X-Request-Id", "local-request")
                        .header("Idempotency-Key", id())
                        .header(TRACE, "ignore-client-trace")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"operation\":\"configure\"}"))
                .andReturn()
                .getResponse();
        assertThat(result.getHeader("X-Request-Id")).isEqualTo("local-request");
        assertThat(result.getHeader("X-Agent-Only")).isNull();
        return result;
    }

    /** 验证下游返回 200 时原样返回建议体并透传合法的 {@code X-RA-Trace} 诊断头。 */
    @Test
    void successfulAdviceKeepsOriginalBodyAndTrace() throws Exception {
        var result = analyze(200, ANSWER, VALID);
        assertThat(result.getStatus()).isEqualTo(200);
        assertThat(result.getHeader(TRACE)).isEqualTo(VALID);
        assertThat(parse(result.getContentAsString(StandardCharsets.UTF_8))).isEqualTo(parse(ANSWER));
    }

    /**
     * 验证下游报错（413/422/503/504）或返回非 JSON 脏响应体时：
     * <ul>
     *   <li>正确映射为稳定机器错误码且响应体彻底脱敏（不包含上游原始错误文本）；</li>
     *   <li>仍保留合法的 {@code X-RA-Trace} 诊断头便于排障。</li>
     * </ul>
     */
    @ParameterizedTest
    @CsvSource({
        "413, 413, TOO_LARGE",
        "422, 422, INVALID_EVIDENCE",
        "503, 503, AI_UNAVAILABLE",
        "504, 503, AI_TIMEOUT",
        "200, 503, AI_INVALID"
    })
    void failureKeepsTraceAndSanitizedProblem(int upstream, int expected, String code) throws Exception {
        var result = analyze(upstream, "agent-error-detail", VALID);
        assertThat(result.getStatus()).isEqualTo(expected);
        assertThat(result.getHeader(TRACE)).isEqualTo(VALID);
        var body = result.getContentAsString(StandardCharsets.UTF_8);
        assertThat(body).doesNotContain("agent-error-detail", VALID);
        assertThat(parse(body).path("code").asText()).isEqualTo(code);
        assertThat(parse(body).path("requestId").asText()).isEqualTo("local-request");
    }

    /** 验证缺失、重复、超长（>5 KiB）、非法 Base64 或非 JSON 对象类型的诊断头会被静默忽略，不影响正常建议返回。 */
    @Test
    void omitsBadOrMissingHeadersWithoutChangingAdvice() throws Exception {
        var oversized = encode("{\"content\":\"" + "a".repeat(3900) + "\"}");
        for (String[] traces : new String[][] {{}, {VALID, VALID}, {oversized}, {"not.base64"}, {encode("[]")}}) {
            var result = analyze(200, ANSWER, traces);
            assertThat(result.getHeader(TRACE)).isNull();
            assertThat(result.getStatus()).isEqualTo(200);
            assertThat(parse(result.getContentAsString(StandardCharsets.UTF_8))).isEqualTo(parse(ANSWER));
            agent.removeContext("/analyze");
        }
    }
}
