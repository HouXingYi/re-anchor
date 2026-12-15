package io.reanchor.server.infra;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.ai.AgentClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HealthApi {
    private final Store store;
    private final AgentClient agent;

    public HealthApi(Store store, AgentClient agent) {
        this.store = store;
        this.agent = agent;
    }

    @GetMapping({"/health", "/actuator/health", "/api/v1/health"})
    public ObjectNode health() {
        store.one("select id from policy_write_lock where id=1");
        return Json.obj().put("status", "UP");
    }

    @GetMapping("/api/v1/capabilities")
    public ObjectNode capabilities() {
        var mode = agent.mode();
        var result = Json.obj()
                .put("name", "Re:Anchor")
                .put("protocolVersion", 1)
                .put("schemaVersion", 1)
                .put("enginePolicy", "dom-v1")
                .put("aiAvailable", !mode.equals("off"))
                .put("mode", mode);
        result.putArray("schemaVersions").add(1);
        result.putArray("enginePolicies").add("dom-v1");
        return result;
    }
}
