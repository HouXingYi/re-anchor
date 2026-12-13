package io.reanchor.server.healing;

import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.Commands;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/repairs")
public class RepairApi {
    private final Commands commands;
    private final Repairs repairs;
    public RepairApi(Commands commands, Repairs repairs) { this.commands = commands; this.repairs = repairs; }

    @GetMapping
    public ArrayNode list(@RequestParam(required = false) String taskId) { return repairs.list(taskId); }
    @GetMapping("/{id}")
    public ObjectNode get(@PathVariable String id) { return repairs.get(id); }
    @PostMapping
    public ObjectNode create(@RequestBody ObjectNode b) { return commands.run("createRepair",b,() -> repairs.create(b)); }
    @PostMapping("/{id}/validations")
    public ObjectNode validate(@PathVariable String id,@RequestBody ObjectNode b) {
        return commands.run("validateRepair",b,() -> repairs.validate(id,b));
    }
    @PostMapping("/{id}/decisions")
    public ObjectNode decide(@PathVariable String id,@RequestBody ObjectNode b) {
        return commands.run("decideRepair",b,() -> repairs.decide(id,b));
    }
}
