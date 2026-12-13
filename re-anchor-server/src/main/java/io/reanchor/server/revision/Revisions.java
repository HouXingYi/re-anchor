package io.reanchor.server.revision;

import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.*;
import org.springframework.stereotype.Service;
import java.util.List;
import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.*;

@Service
public class Revisions {
    private final Store db;
    public Revisions(Store db) { this.db = db; }

    public ArrayNode tasks(String env) {
        var rows = env == null ? db.rows("select id from task where active_rev>0 order by updated_at desc")
            : db.rows("select id from task where active_rev>0 and env_id=? order by updated_at desc", env);
        ArrayNode out = array();
        for (var row : rows) out.add(task(row.get("id").asText()));
        return out;
    }

    public ObjectNode task(String taskId) {
        var task = db.one("select * from task where id=?", taskId);
        task.put("taskId", taskId);
        int active = task.path("activeRev").asInt();
        if (active > 0) task.setAll(snapshot(taskId, active));
        task.set("grants", db.list("select * from grant_record where task_id=? and state='ACTIVE' order by issued_at desc", taskId));
        db.maybe("select * from schedule where task_id=?", taskId).ifPresent(item -> task.set("schedule", item));
        return task;
    }

    public ArrayNode history(String id) {
        var out = array();
        for (var row : db.rows("select rev from revision where task_id=? order by rev desc", id))
            out.add(snapshot(id, row.get("rev").asInt()));
        return out;
    }

    public ObjectNode snapshot(String taskId, int rev) {
        var row = db.one("""
            select r.task_id,r.rev as revision,r.name,r.parent_rev,r.reason,r.confirmed_at,r.bundle_json as fingerprint_json,
                   p.path_json,p.digest as path_digest,r.draft_id,r.evidence_id
            from revision r join path_revision p on r.path_id=p.id where r.task_id=? and r.rev=?
            """, taskId, rev);
        return merge(row, row.remove("path"));
    }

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
            db.write("insert into task(id,env_id,name,active_rev,state,updated_at) values(?,?,?,0,'DRAFT',?)",
                taskId, envId, name, db.now());
        } else require(task.get().get("envId").asText().equals(envId), "任务不可切换环境");
        ObjectNode content = content(input);
        var draftId = id();
        db.write("insert into draft(id,task_id,base_revision,draft_revision,candidate_hash,content_json,status) values(?,?,?,1,?,?,'EDITING')",
            draftId, taskId, current, sha(content.path("fingerprint")), content.toString());
        return draft(draftId);
    }

    private ObjectNode content(ObjectNode data) {
        var content = only(data,"name","envId","fingerprint","steps","startUrl","riskRevision","parameters","ready",
            "intent","originalIntent","clarifications","documentEpoch","contextRevision");
        text(content, "name", 160);
        if (!content.has("steps")) content.set("steps", array());
        if (content.hasNonNull("fingerprint")) Fingerprint.validate(content.get("fingerprint"));
        return content;
    }

    public ObjectNode updateDraft(String id, ObjectNode input) {
        ObjectNode old = draft(id);
        int prior = old.get("draftRevision").asInt();
        revision(input.path("expectedDraftRevision").asInt(input.path("draftRevision").asInt(-1)), prior);
        check("EDITING".equals(old.get("status").asText()), "INVALID_STATE", "草稿已发布");
        require(!input.has("envId") || input.get("envId").equals(old.get("envId")), "不可切换环境");
        var content = content(merge(old, input));
        db.write("update draft set draft_revision=?, content_json=?, candidate_hash=? where id=?",
            prior + 1, content.toString(), sha(content.path("fingerprint")), id);
        return draft(id);
    }

    public ObjectNode addEvidence(String id, ObjectNode proof) {
        var draft = draft(id);
        check("EDITING".equals(draft.path("status").asText()), "INVALID_STATE", "草稿已发布");
        revision(proof.path("draftRevision").asInt(-1), draft.get("draftRevision").asInt());
        check(draft.get("candidateHash").asText().equals(proof.path("candidateHash").asText()), "EVIDENCE_REQUIRED", "候选已变更");
        for (String field : List.of("documentEpoch", "contextRevision")) {
            if (draft.has(field)) check(draft.get(field).equals(proof.path(field)), "EVIDENCE_REQUIRED", "预览上下文已变化");
        }
        Fingerprint.validate(draft.path("fingerprint"));
        Fingerprint.evidence(proof, draft.get("fingerprint"));
        String evidenceId = id();
        db.write("insert into evidence(id,draft_id,draft_revision,candidate_hash,proof_json,created_at) values(?,?,?,?,?,?)",
            evidenceId, id, draft.get("draftRevision").asInt(), unhex(draft.get("candidateHash").asText()), proof.toString(), db.now());
        return obj().put("id",evidenceId).put("evidenceId", evidenceId).put("draftId", id);
    }

    public ObjectNode publish(String taskId, ObjectNode input) {
        check(yes(input,"confirmed"), "CONFIRMATION_REQUIRED", "请确认意图和高亮范围");
        ObjectNode draft;
        String evidenceId;
        if (input.hasNonNull("draftId")) {
            draft = draft(key(input,"draftId"));
            evidenceId = key(input,"evidenceId");
            require(draft.get("taskId").asText().equals(taskId), "草稿不属于当前任务");
        } else {
            draft = createDraft(taskId, input);
            taskId = key(draft,"taskId");
            check(input.path("evidence").isObject(), "EVIDENCE_REQUIRED", "缺少预览凭据");
            ObjectNode proof = input.withObject("/evidence").deepCopy();
            if (!proof.has("candidateHash")) proof.set("candidateHash", draft.get("candidateHash"));
            proof.set("draftRevision", draft.get("draftRevision"));
            evidenceId = key(addEvidence(key(draft,"id"), proof), "id");
        }
        check("EDITING".equals(draft.path("status").asText()), "INVALID_STATE", "该草稿已发布");
        var proof = db.one("select * from evidence where id=? and draft_id=?", evidenceId, key(draft,"id"));
        check(proof.get("draftRevision").equals(draft.get("draftRevision")) && proof.get("candidateHash").equals(draft.get("candidateHash")),
            "EVIDENCE_REQUIRED", "本次修改需要重新验证");
        for (String field : List.of("documentId","documentEpoch","contextRevision")) {
            if (input.has(field)) check(input.get(field).equals(proof.get("proof").path(field)), "EVIDENCE_REQUIRED", "页面已变化");
        }
        int base = draft.get("baseRevision").asInt();
        revision(input.path("expectedRev").asInt(input.path("parentRevision").asInt(0)), base);
        append(taskId, base, draft, "PUBLISH", key(draft,"id"), evidenceId);
        db.write("update draft set status='PUBLISHED' where id=?", key(draft,"id"));
        return task(taskId);
    }

    public ObjectNode rollback(String taskId, ObjectNode body) {
        check(yes(body,"confirmed"), "CONFIRMATION_REQUIRED", "请确认回退");
        int prior = number(body,"expectedRev",1,Integer.MAX_VALUE);
        int target = number(body,"revision",1,prior);
        ObjectNode previous = snapshot(taskId, target);
        append(taskId, prior, previous, "ROLLBACK", previous.path("draftId").asText(null), previous.path("evidenceId").asText(null));
        return task(taskId);
    }

    /** Caller already holds business transaction and control slot. Publish a fresh immutable version. */
    public int append(String taskId, int expected, ObjectNode content, String reason, String draft, String proof) {
        var task = db.one("select * from task where id=? for update", taskId);
        revision(expected, task.get("activeRev").asInt());
        String env = key(task,"envId");
        require(env.equals(key(content,"envId")), "环境不匹配");
        check(db.maybe("select id from replay_run where task_id=? and status in ('RUNNING','PAUSED','OUTCOME_UNKNOWN')", taskId).isEmpty(),
            "CONTROL_BUSY", "任务执行中，无法修改版本");
        Fingerprint.validate(content.path("fingerprint"));
        ObjectNode path = Fingerprint.path(content);
        byte[] digest = sha(path);
        String pathId = db.maybe("select id from path_revision where env_id=? and digest=?", env, digest)
            .map(p -> key(p,"id")).orElseGet(() -> {
                String id = id();
                db.write("insert into path_revision(id,env_id,path_json,digest) values(?,?,?,?)", id, env, path.toString(), digest);
                return id;
            });
        int next = expected + 1;
        var name = text(content,"name",160);
        db.write("""
            insert into revision(task_id,rev,parent_rev,path_id,name,bundle_json,draft_id,evidence_id,reason,confirmed_at)
            values(?,?,?,?,?,?,?,?,?,?)
            """, taskId, next, expected == 0 ? null : expected, pathId, name, content.get("fingerprint").toString(), draft, proof, reason, db.now());
        check(db.write("update task set active_rev=?,name=?,state='ACTIVE',updated_at=? where id=? and active_rev=?",
            next,name,db.now(),taskId,expected) == 1, "REVISION_CONFLICT", "版本已变化");
        db.write("update grant_record set state='REVOKED',revoked_at=? where task_id=? and state='ACTIVE' and path_digest<>?",
            db.now(), taskId, digest);
        db.write("update repair set status='STALE' where task_id=? and status in ('PENDING','VERIFIED','VALIDATING')", taskId);
        return next;
    }
}
