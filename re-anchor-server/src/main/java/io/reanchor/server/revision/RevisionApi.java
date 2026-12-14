package io.reanchor.server.revision;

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
public class RevisionApi {
    private final Revisions revisions;
    private final Commands commands;
    private final Drafts drafts;

    public RevisionApi(Revisions revisions, Commands commands, Drafts drafts) {
        this.drafts = drafts;
        this.revisions = revisions;
        this.commands = commands;
    }

    @PostMapping("/drafts")
    public ObjectNode draft(@RequestBody ObjectNode body) {
        return commands.run(
                "createDraft",
                body,
                () -> drafts.createDraft(body.path("taskId").asText(null), body));
    }

    @GetMapping("/drafts/{id}")
    public ObjectNode draft(@PathVariable String id) {
        return drafts.draft(id);
    }

    @PutMapping("/drafts/{id}")
    public ObjectNode edit(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("updateDraft", body, () -> drafts.updateDraft(id, body));
    }

    @PostMapping("/drafts/{id}/evidence")
    public ObjectNode preview(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("addEvidence", body, () -> drafts.addEvidence(id, body));
    }

    @GetMapping("/tasks")
    public ArrayNode tasks(@RequestParam(required = false) String envId) {
        return revisions.tasks(envId);
    }

    @GetMapping("/tasks/{id}")
    public ObjectNode task(@PathVariable String id) {
        return revisions.task(id);
    }

    @GetMapping("/tasks/{id}/revisions")
    public ArrayNode history(@PathVariable String id) {
        return revisions.history(id);
    }

    @GetMapping("/tasks/{id}/bundle")
    public ObjectNode export(@PathVariable String id, @RequestParam(required = false) Integer revision) {
        var snapshot = revision == null ? revisions.task(id) : revisions.snapshot(id, revision);
        return (ObjectNode) snapshot.get("fingerprint");
    }

    @PostMapping("/tasks/{id}/revisions")
    public ObjectNode publish(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("publishRevision", body, () -> revisions.publish(id, body));
    }

    @PostMapping("/tasks/{id}/rollback")
    public ObjectNode rollback(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("rollbackRevision", body, () -> revisions.rollback(id, body));
    }

    @GetMapping("/commands/{operation}/{key}")
    public ObjectNode receipt(@PathVariable String operation, @PathVariable String key) {
        return commands.lookup(operation, key);
    }
}
