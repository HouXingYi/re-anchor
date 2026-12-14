package io.reanchor.server.revision;

import static io.reanchor.server.infra.Json.array;
import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.identifier;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.merge;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.only;
import static io.reanchor.server.infra.Json.sha;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Json.unhex;
import static io.reanchor.server.infra.Json.yes;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;
import static io.reanchor.server.infra.Problem.revision;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import java.util.List;
import org.springframework.stereotype.Service;

@Service
public class Drafts {
    private final Store db;

    public Drafts(Store db) {
        this.db = db;
    }

    record Prepared(ObjectNode draft, String evidenceId) {}

    public ObjectNode draft(String id) {
        var row = db.one("select * from draft where id=?", id);
        row.put("draftId", id);
        return merge(row, row.remove("content"));
    }

    public ObjectNode createDraft(String target, ObjectNode input) {
        String taskId = target == null || target.equals("new") ? id() : identifier(target);
        String envId = key(input, "envId");
        db.one("select id from environment where id=? and state='ACTIVE'", envId);
        var task = db.maybe("select * from task where id=? for update", taskId);
        int current = task.map(t -> t.get("activeRev").asInt()).orElse(0);
        revision(input.path("expectedRev").asInt(input.path("parentRevision").asInt(0)), current);
        String name = text(input, "name", 160);
        if (task.isEmpty()) {
            db.write(
                    "insert into task(id,env_id,name,active_rev,state,updated_at) values(?,?,?,0,'DRAFT',?)",
                    taskId,
                    envId,
                    name,
                    db.now());
        } else require(task.get().get("envId").asText().equals(envId), "任务不可切换环境");
        ObjectNode content = content(input);
        var draftId = id();
        db.write(
                "insert into draft(id,task_id,base_revision,draft_revision,candidate_hash,content_json,status) values(?,?,?,1,?,?,'EDITING')",
                draftId,
                taskId,
                current,
                sha(content.path("fingerprint")),
                content.toString());
        return draft(draftId);
    }

    private ObjectNode content(ObjectNode data) {
        var content = only(
                data,
                "name",
                "envId",
                "fingerprint",
                "steps",
                "startUrl",
                "riskRevision",
                "parameters",
                "ready",
                "intent",
                "originalIntent",
                "clarifications",
                "documentEpoch",
                "contextRevision");
        text(content, "name", 160);
        if (!content.has("steps")) content.set("steps", array());
        if (content.hasNonNull("fingerprint")) Fingerprint.validate(content.get("fingerprint"));
        return content;
    }

    public ObjectNode updateDraft(String id, ObjectNode input) {
        ObjectNode old = draft(id);
        int prior = old.get("draftRevision").asInt();
        revision(
                input.path("expectedDraftRevision")
                        .asInt(input.path("draftRevision").asInt(-1)),
                prior);
        check("EDITING".equals(old.get("status").asText()), "INVALID_STATE", "草稿已发布");
        require(!input.has("envId") || input.get("envId").equals(old.get("envId")), "不可切换环境");
        var content = content(merge(old, input));
        db.write(
                "update draft set draft_revision=?, content_json=?, candidate_hash=? where id=?",
                prior + 1,
                content.toString(),
                sha(content.path("fingerprint")),
                id);
        return draft(id);
    }

    public ObjectNode addEvidence(String id, ObjectNode proof) {
        var draft = draft(id);
        check("EDITING".equals(draft.path("status").asText()), "INVALID_STATE", "草稿已发布");
        revision(
                proof.path("draftRevision").asInt(-1),
                draft.get("draftRevision").asInt());
        check(
                draft.get("candidateHash")
                        .asText()
                        .equals(proof.path("candidateHash").asText()),
                "EVIDENCE_REQUIRED",
                "候选已变更");
        for (String field : List.of("documentEpoch", "contextRevision")) {
            if (draft.has(field)) check(draft.get(field).equals(proof.path(field)), "EVIDENCE_REQUIRED", "预览上下文已变化");
        }
        Fingerprint.validate(draft.path("fingerprint"));
        Fingerprint.evidence(proof, draft.get("fingerprint"));
        String evidenceId = id();
        db.write(
                "insert into evidence(id,draft_id,draft_revision,candidate_hash,proof_json,created_at) values(?,?,?,?,?,?)",
                evidenceId,
                id,
                draft.get("draftRevision").asInt(),
                unhex(draft.get("candidateHash").asText()),
                proof.toString(),
                db.now());
        return obj().put("id", evidenceId).put("evidenceId", evidenceId).put("draftId", id);
    }

    /** Both inline publishing and saved drafts must pass the same evidence checks. */
    Prepared prepare(String taskId, ObjectNode input) {
        check(yes(input, "confirmed"), "CONFIRMATION_REQUIRED", "请确认意图和高亮范围");
        ObjectNode draft;
        String evidenceId;
        if (input.hasNonNull("draftId")) {
            draft = draft(key(input, "draftId"));
            evidenceId = key(input, "evidenceId");
            require(draft.get("taskId").asText().equals(taskId), "草稿不属于当前任务");
        } else {
            draft = createDraft(taskId, input);

            check(input.path("evidence").isObject(), "EVIDENCE_REQUIRED", "缺少预览凭据");
            ObjectNode proof = input.withObject("/evidence").deepCopy();
            if (!proof.has("candidateHash")) proof.set("candidateHash", draft.get("candidateHash"));
            proof.set("draftRevision", draft.get("draftRevision"));
            evidenceId = key(addEvidence(key(draft, "id"), proof), "id");
        }
        check("EDITING".equals(draft.path("status").asText()), "INVALID_STATE", "该草稿已发布");
        var proof = db.one("select * from evidence where id=? and draft_id=?", evidenceId, key(draft, "id"));
        check(
                proof.get("draftRevision").equals(draft.get("draftRevision"))
                        && proof.get("candidateHash").equals(draft.get("candidateHash")),
                "EVIDENCE_REQUIRED",
                "本次修改需要重新验证");
        for (String field : List.of("documentId", "documentEpoch", "contextRevision")) {
            if (input.has(field))
                check(input.get(field).equals(proof.get("proof").path(field)), "EVIDENCE_REQUIRED", "页面已变化");
        }
        int base = draft.get("baseRevision").asInt();
        revision(input.path("expectedRev").asInt(input.path("parentRevision").asInt(0)), base);
        return new Prepared(draft, evidenceId);
    }

    void markPublished(String draftId) {
        db.write("update draft set status='PUBLISHED' where id=?", draftId);
    }
}
