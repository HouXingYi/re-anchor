package io.reanchor.server.policy;

import static io.reanchor.server.infra.Json.obj;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Commands;
import io.reanchor.server.infra.Store;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class PolicyApi {
    private final Store db;
    private final Commands commands;
    private final Catalog catalog;
    private final TargetAssets assets;
    private final CaptureBatch captures;

    public PolicyApi(Store db, Commands commands, Catalog catalog, TargetAssets assets, CaptureBatch captures) {
        this.db = db;
        this.commands = commands;
        this.catalog = catalog;
        this.assets = assets;
        this.captures = captures;
    }

    @PostMapping("/captures")
    public ObjectNode capture(@RequestBody ObjectNode body) {
        return commands.run("capture.save", body, () -> captures.save(body));
    }

    @GetMapping("/studio")
    @Transactional(readOnly = true)
    public ObjectNode listing(@RequestParam String envId) {
        return catalog.listing(envId);
    }

    @PostMapping("/policies")
    public ObjectNode policy(@RequestBody ObjectNode body) {
        return commands.run("policy.create", body, () -> catalog.createPolicy(body));
    }

    @PatchMapping("/policies/{id}")
    public ObjectNode editPolicy(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("policy.edit", body, () -> catalog.editPolicy(id, body));
    }

    @DeleteMapping("/policies/{id}")
    public ObjectNode removePolicy(@PathVariable String id) {
        return commands.run("policy.delete", obj(), () -> catalog.remove("access_policy", id));
    }

    @PostMapping("/rules")
    public ObjectNode rule(@RequestBody ObjectNode body) {
        return commands.run("rule.create", body, () -> catalog.createRule(body));
    }

    @PatchMapping("/rules/{id}")
    public ObjectNode editRule(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("rule.edit", body, () -> catalog.editRule(id, body));
    }

    @DeleteMapping("/rules/{id}")
    public ObjectNode removeRule(@PathVariable String id) {
        return commands.run("rule.delete", obj(), () -> catalog.remove("url_rule", id));
    }

    @PostMapping("/targets")
    public ObjectNode target(@RequestBody ObjectNode body) {
        return commands.run("target.create", body, () -> assets.create(body));
    }

    @GetMapping("/targets/{id}")
    public ObjectNode detail(@PathVariable String id) {
        return assets.detail(id);
    }

    @PatchMapping("/targets/{id}")
    public ObjectNode editTarget(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("target.edit", body, () -> catalog.editTarget(id, body));
    }

    @DeleteMapping("/targets/{id}")
    public ObjectNode removeTarget(@PathVariable String id) {
        return commands.run("target.delete", obj(), () -> catalog.remove("protected_target", id));
    }

    @PostMapping("/targets/{id}/repair")
    public ObjectNode repair(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("target.repair", body, () -> assets.replace(id, body, true));
    }

    @PostMapping("/targets/{id}/recapture")
    public ObjectNode recapture(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("target.recapture", body, () -> assets.replace(id, body, false));
    }

    @PostMapping("/targets/{id}/sample")
    public ObjectNode sample(@PathVariable String id) {
        return commands.run("target.sample", obj(), () -> assets.sample(id));
    }

    @DeleteMapping("/todos/{id}")
    public ObjectNode ignore(@PathVariable String id) {
        return commands.run("todo.ignore", obj(), () -> catalog.remove("healing_todo", id));
    }
}
