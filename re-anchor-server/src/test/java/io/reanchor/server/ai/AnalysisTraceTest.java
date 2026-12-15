package io.reanchor.server.ai;

import static io.reanchor.server.infra.Json.bytes;
import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.parse;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.sun.net.httpserver.HttpServer;
import io.reanchor.server.infra.Errors;
import io.reanchor.server.infra.HttpBoundary;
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

    @Test
    void successfulAdviceKeepsOriginalBodyAndTrace() throws Exception {
        var result = analyze(200, ANSWER, VALID);
        assertThat(result.getStatus()).isEqualTo(200);
        assertThat(result.getHeader(TRACE)).isEqualTo(VALID);
        assertThat(parse(result.getContentAsString(StandardCharsets.UTF_8))).isEqualTo(parse(ANSWER));
    }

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
