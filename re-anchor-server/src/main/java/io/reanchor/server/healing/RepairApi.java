package io.reanchor.server.healing;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Commands;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/repairs")
public class RepairApi {
    private final Commands commands;
    private final Repairs repairs;

    public RepairApi(Commands commands, Repairs repairs) {
        this.commands = commands;
        this.repairs = repairs;
    }

    @GetMapping
    public ArrayNode list(@RequestParam(required = false) String taskId) {
        return repairs.list(taskId);
    }

    @GetMapping("/{id}")
    public ObjectNode get(@PathVariable String id) {
        return repairs.get(id);
    }

    @PostMapping
    public ObjectNode create(@RequestBody ObjectNode body) {
        return commands.run("createRepair", body, () -> repairs.create(body));
    }

    @PostMapping("/{id}/validations")
    public ObjectNode validate(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("validateRepair", body, () -> repairs.validate(id, body));
    }

    @PostMapping("/{id}/decisions")
    public ObjectNode decide(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("decideRepair", body, () -> repairs.decide(id, body));
    }
}
