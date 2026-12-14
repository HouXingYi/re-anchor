package io.reanchor.server.replay;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Commands;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
public class ReplayApi {
    private final Execution execution;
    private final Commands commands;
    private final BrowserControl control;
    private final RunRecords records;
    private final StepJournal journal;

    public ReplayApi(
            Execution execution, Commands commands, BrowserControl control, RunRecords records, StepJournal journal) {
        this.execution = execution;
        this.commands = commands;
        this.control = control;
        this.records = records;
        this.journal = journal;
    }

    @PutMapping("/control/session")
    public ObjectNode session(@RequestBody ObjectNode body) {
        return commands.run("heartbeat", body, () -> control.heartbeat(body));
    }

    @GetMapping("/control/recovery")
    public ObjectNode recovery() {
        return control.recovery();
    }

    @PostMapping("/runs")
    public ObjectNode claim(@RequestBody ObjectNode body) {
        return commands.run("claimRun", body, () -> execution.claim(body));
    }

    @GetMapping("/runs/{id}")
    public ObjectNode one(@PathVariable String id) {
        return records.get(id);
    }

    @GetMapping("/runs")
    public ArrayNode history(@RequestParam(required = false) String taskId) {
        return records.history(taskId);
    }

    @PostMapping("/runs/{id}/steps/{no}/events")
    public ObjectNode step(@PathVariable String id, @PathVariable int no, @RequestBody ObjectNode body) {
        return commands.run("recordStep", body, () -> journal.record(id, no, body));
    }

    @PostMapping("/runs/{id}/transitions")
    public ObjectNode transition(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("transitionRun", body, () -> execution.transition(id, body));
    }
}
