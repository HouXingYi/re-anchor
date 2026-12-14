package io.reanchor.server.ai;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Commands;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/ai-jobs")
public class JobApi {
    private final Commands commands;
    private final Jobs jobs;

    public JobApi(Commands commands, Jobs jobs) {
        this.commands = commands;
        this.jobs = jobs;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.ACCEPTED)
    public ObjectNode start(@RequestBody ObjectNode body) {
        return commands.run("createJob", body, () -> jobs.create(body));
    }

    @GetMapping("/{id}")
    public ObjectNode status(@PathVariable String id) {
        return jobs.get(id);
    }

    @PostMapping("/{id}/turns")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public ObjectNode next(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("nextTurn", body, () -> jobs.next(id, body));
    }

    @PostMapping("/{id}/cancel")
    public ObjectNode cancel(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("cancelJob", body, () -> jobs.cancel(id));
    }
}
