package io.reanchor.server.ai;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Commands;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/ai-jobs")
public class JobApi {
    private final Commands commands;
    private final Jobs jobs;
    public JobApi(Commands commands, Jobs jobs) { this.commands = commands; this.jobs = jobs; }
    @PostMapping
    @ResponseStatus(HttpStatus.ACCEPTED)
    public ObjectNode start(@RequestBody ObjectNode b) { return commands.run("createJob",b, () -> jobs.create(b)); }
    @GetMapping("/{id}")
    public ObjectNode status(@PathVariable String id) { return jobs.get(id); }
    @PostMapping("/{id}/turns")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public ObjectNode next(@PathVariable String id, @RequestBody ObjectNode b) {
        return commands.run("nextTurn",b, () -> jobs.next(id,b));
    }
    @PostMapping("/{id}/cancel")
    public ObjectNode cancel(@PathVariable String id, @RequestBody ObjectNode b) {
        return commands.run("cancelJob",b, () -> jobs.cancel(id));
    }
}
