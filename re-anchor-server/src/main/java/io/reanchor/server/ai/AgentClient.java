package io.reanchor.server.ai;

import static io.reanchor.server.infra.Json.inspect;
import static io.reanchor.server.infra.Json.parse;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Problem;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class AgentClient {
    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(2);
    private static final Duration HEALTH_TIMEOUT = Duration.ofSeconds(2);
    // Give the agent enough time to return its own 30 s model timeout.
    private static final Duration TURN_TIMEOUT = Duration.ofSeconds(34);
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

    public ObjectNode turn(ObjectNode input) {
        var request = HttpRequest.newBuilder(url.resolve("/internal/v1/turns"))
                .timeout(TURN_TIMEOUT)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(input.toString()))
                .build();
        HttpResponse<String> response;
        try {
            response = client.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (HttpTimeoutException e) {
            throw new Problem(503, "AI_TIMEOUT", "模型调用超时，结果未知");
        } catch (Exception e) {
            throw new Problem(503, "AI_UNAVAILABLE", "分析服务不可用");
        }
        if (response.statusCode() == 422) throw new Problem(422, "INVALID_EVIDENCE", "上下文无效");
        if (response.statusCode() != 200)
            throw new Problem(503, response.statusCode() == 504 ? "AI_TIMEOUT" : "AI_UNAVAILABLE", "分析服务不可用");
        var result = (ObjectNode) parse(response.body());
        inspect(result, 0);
        for (String field : List.of("jobId", "turn", "operation", "inputHash", "contractVersion")) {
            if (!input.path(field).equals(result.path(field))) throw new Problem(422, "AI_STALE", "分析关联信息不符");
        }
        return result;
    }
}
