package io.reanchor.server.scheduler;

import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.Commands;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class ScheduleApi {
    private final Commands commands;
    private final Planner planner;
    public ScheduleApi(Commands commands, Planner planner) { this.commands = commands; this.planner = planner; }

    @PostMapping("/grants")
    public ObjectNode grant(@RequestBody ObjectNode b) {
        return commands.run("createGrant",b, () -> planner.grant(b));
    }
    @PostMapping("/grants/{id}/revoke")
    public ObjectNode revoke(@PathVariable String id, @RequestBody ObjectNode b) {
        return commands.run("revokeGrant",b, () -> planner.revoke(id));
    }
    @PutMapping("/tasks/{id}/schedule")
    public ObjectNode configure(@PathVariable String id, @RequestBody ObjectNode b) {
        return commands.run("configureSchedule",b, () -> planner.configure(id,b));
    }
    @GetMapping("/pending-runs")
    public ArrayNode pending() { return planner.pending(); }
}
