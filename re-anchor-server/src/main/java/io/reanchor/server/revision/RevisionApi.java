package io.reanchor.server.revision;

import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.Commands;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class RevisionApi {
    private final Revisions revisions;
    private final Commands commands;
    public RevisionApi(Revisions revisions, Commands commands) { this.revisions = revisions; this.commands = commands; }

    @PostMapping("/drafts")
    public ObjectNode draft(@RequestBody ObjectNode b) {
        return commands.run("createDraft", b, () -> revisions.createDraft(b.path("taskId").asText(null), b));
    }
    @GetMapping("/drafts/{id}")
    public ObjectNode draft(@PathVariable String id) { return revisions.draft(id); }
    @PutMapping("/drafts/{id}")
    public ObjectNode edit(@PathVariable String id, @RequestBody ObjectNode b) {
        return commands.run("updateDraft", b, () -> revisions.updateDraft(id,b));
    }
    @PostMapping("/drafts/{id}/evidence")
    public ObjectNode preview(@PathVariable String id, @RequestBody ObjectNode b) {
        return commands.run("addEvidence", b, () -> revisions.addEvidence(id,b));
    }
    @GetMapping("/tasks")
    public ArrayNode tasks(@RequestParam(required = false) String envId) { return revisions.tasks(envId); }
    @GetMapping("/tasks/{id}")
    public ObjectNode task(@PathVariable String id) { return revisions.task(id); }
    @GetMapping("/tasks/{id}/revisions")
    public ArrayNode history(@PathVariable String id) { return revisions.history(id); }
    @GetMapping("/tasks/{id}/bundle")
    public ObjectNode export(@PathVariable String id, @RequestParam(required = false) Integer revision) {
        var snapshot = revision == null ? revisions.task(id) : revisions.snapshot(id,revision);
        return (ObjectNode) snapshot.get("fingerprint");
    }
    @PostMapping("/tasks/{id}/revisions")
    public ObjectNode publish(@PathVariable String id, @RequestBody ObjectNode b) {
        return commands.run("publishRevision",b, () -> revisions.publish(id,b));
    }
    @PostMapping("/tasks/{id}/rollback")
    public ObjectNode rollback(@PathVariable String id,@RequestBody ObjectNode b) {
        return commands.run("rollbackRevision",b, () -> revisions.rollback(id,b));
    }
    @GetMapping("/commands/{operation}/{key}")
    public ObjectNode receipt(@PathVariable String operation, @PathVariable String key) {
        return commands.lookup(operation,key);
    }
}
