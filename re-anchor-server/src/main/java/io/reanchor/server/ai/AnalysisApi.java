package io.reanchor.server.ai;

import static io.reanchor.server.infra.Json.bytes;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.HttpBoundary;
import jakarta.servlet.http.HttpServletResponse;
import java.util.Set;
import org.springframework.web.bind.annotation.*;

@RestController
public class AnalysisApi {
    private final AgentClient client;

    public AnalysisApi(AgentClient client) {
        this.client = client;
    }

    /** On-demand inference only. Never store page screenshots in request receipts or hold a database lock. */
    @PostMapping("/api/v1/analyze")
    public ObjectNode analyze(@RequestBody ObjectNode data, HttpServletResponse response) {
        require(Set.of("configure", "capture", "repair", "test").contains(text(data, "operation", 16)), "分析类型无效");
        var json = bytes(data.toString());
        require(json.length <= HttpBoundary.MAX_REQUEST_BYTES, "分析内容超过 16 MiB");
        return client.analyze(json, trace -> response.setHeader(AgentClient.TRACE_HEADER, trace));
    }
}
