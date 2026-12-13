package io.reanchor.server.replay;

import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.Commands;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class ReplayApi {
    private final Execution execution;
    private final Commands commands;
    public ReplayApi(Execution execution, Commands commands) { this.execution = execution; this.commands = commands; }

    @PutMapping("/control/session")
    public ObjectNode session(@RequestBody ObjectNode b) {
        return commands.run("heartbeat",b, () -> execution.heartbeat(b));
    }
    @GetMapping("/control/recovery")
    public ObjectNode recovery() { return execution.recovery(); }
    @PostMapping("/runs")
    public ObjectNode claim(@RequestBody ObjectNode b) {
        return commands.run("claimRun",b, () -> execution.claim(b));
    }
    @GetMapping("/runs/{id}")
    public ObjectNode one(@PathVariable String id) { return execution.get(id); }
    @GetMapping("/runs")
    public ArrayNode history(@RequestParam(required = false) String taskId) { return execution.history(taskId); }
    @PostMapping("/runs/{id}/steps/{no}/events")
    public ObjectNode step(@PathVariable String id, @PathVariable int no, @RequestBody ObjectNode b) {
        return commands.run("recordStep",b, () -> execution.step(id,no,b));
    }
    @PostMapping("/runs/{id}/transitions")
    public ObjectNode transition(@PathVariable String id, @RequestBody ObjectNode b) {
        return commands.run("transitionRun",b, () -> execution.transition(id,b));
    }
}
