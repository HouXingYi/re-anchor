package io.reanchor.server.revision;

import static io.reanchor.server.infra.Json.array;
import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.merge;
import static io.reanchor.server.infra.Json.number;
import static io.reanchor.server.infra.Json.sha;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Json.yes;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;
import static io.reanchor.server.infra.Problem.revision;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import org.springframework.stereotype.Service;

@Service
public class Revisions {
    private final Store db;
    private final Drafts drafts;

    public Revisions(Store db, Drafts drafts) {
        this.db = db;
        this.drafts = drafts;
    }

    public ArrayNode tasks(String env) {
        var rows = env == null
                ? db.rows("select id from task where active_rev>0 order by updated_at desc")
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
        task.set(
                "grants",
                db.list(
                        "select * from grant_record where task_id=? and state='ACTIVE' order by issued_at desc",
                        taskId));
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
        var row = db.one(
                """
            select r.task_id,r.rev as revision,r.name,r.parent_rev,r.reason,r.confirmed_at,r.bundle_json as fingerprint_json,
                   p.path_json,p.digest as path_digest,r.draft_id,r.evidence_id
            from revision r join path_revision p on r.path_id=p.id where r.task_id=? and r.rev=?
            """,
                taskId,
                rev);
        return merge(row, row.remove("path"));
    }

    public ObjectNode publish(String taskId, ObjectNode input) {
        var prepared = drafts.prepare(taskId, input);
        var draft = prepared.draft();
        String target = key(draft, "taskId");
        String draftId = key(draft, "id");
        append(target, draft.get("baseRevision").asInt(), draft, "PUBLISH", draftId, prepared.evidenceId());
        drafts.markPublished(draftId);
        return task(target);
    }

    public ObjectNode rollback(String taskId, ObjectNode body) {
        check(yes(body, "confirmed"), "CONFIRMATION_REQUIRED", "请确认回退");
        int prior = number(body, "expectedRev", 1, Integer.MAX_VALUE);
        int target = number(body, "revision", 1, prior);
        ObjectNode previous = snapshot(taskId, target);
        append(
                taskId,
                prior,
                previous,
                "ROLLBACK",
                previous.path("draftId").asText(null),
                previous.path("evidenceId").asText(null));
        return task(taskId);
    }

    /** Caller already holds business transaction and control slot. Publish a fresh immutable version. */
    public int append(String taskId, int expected, ObjectNode content, String reason, String draft, String proof) {
        var task = db.one("select * from task where id=? for update", taskId);
        revision(expected, task.get("activeRev").asInt());
        String env = key(task, "envId");
        require(env.equals(key(content, "envId")), "环境不匹配");
        check(
                db.maybe(
                                "select id from replay_run where task_id=? and status in ('RUNNING','PAUSED','OUTCOME_UNKNOWN')",
                                taskId)
                        .isEmpty(),
                "CONTROL_BUSY",
                "任务执行中，无法修改版本");
        Fingerprint.validate(content.path("fingerprint"));
        ObjectNode path = Fingerprint.path(content);
        byte[] digest = sha(path);
        String pathId = resolvePath(env, path, digest);
        int next = expected + 1;
        var name = text(content, "name", 160);
        db.write(
                """
            insert into revision(task_id,rev,parent_rev,path_id,name,bundle_json,draft_id,evidence_id,reason,confirmed_at)
            values(?,?,?,?,?,?,?,?,?,?)
            """,
                taskId,
                next,
                expected == 0 ? null : expected,
                pathId,
                name,
                content.get("fingerprint").toString(),
                draft,
                proof,
                reason,
                db.now());
        check(
                db.write(
                                "update task set active_rev=?,name=?,state='ACTIVE',updated_at=? where id=? and active_rev=?",
                                next,
                                name,
                                db.now(),
                                taskId,
                                expected)
                        == 1,
                "REVISION_CONFLICT",
                "版本已变化");
        db.write(
                "update grant_record set state='REVOKED',revoked_at=? where task_id=? and state='ACTIVE' and path_digest<>?",
                db.now(),
                taskId,
                digest);
        db.write(
                "update repair set status='STALE' where task_id=? and status in ('PENDING','VERIFIED','VALIDATING')",
                taskId);
        return next;
    }

    private String resolvePath(String env, ObjectNode path, byte[] digest) {
        var existing = db.maybe("select id from path_revision where env_id=? and digest=?", env, digest);
        if (existing.isPresent()) return key(existing.get(), "id");
        String pathId = id();
        db.write(
                "insert into path_revision(id,env_id,path_json,digest) values(?,?,?,?)",
                pathId,
                env,
                path.toString(),
                digest);
        return pathId;
    }
}
