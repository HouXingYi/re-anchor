package io.reanchor.server.scheduler;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Commands;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
public class ScheduleApi {
    private final Commands commands;
    private final Planner planner;

    private final Grants grants;

    public ScheduleApi(Commands commands, Planner planner, Grants grants) {
        this.grants = grants;
        this.commands = commands;
        this.planner = planner;
    }

    @PostMapping("/grants")
    public ObjectNode grant(@RequestBody ObjectNode body) {
        return commands.run("createGrant", body, () -> grants.grant(body));
    }

    @PostMapping("/grants/{id}/revoke")
    public ObjectNode revoke(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("revokeGrant", body, () -> grants.revoke(id));
    }

    @PutMapping("/tasks/{id}/schedule")
    public ObjectNode configure(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("configureSchedule", body, () -> planner.configure(id, body));
    }

    @GetMapping("/pending-runs")
    public ArrayNode pending() {
        return planner.pending();
    }
}
