package io.reanchor.server.scheduler;

import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Json.unhex;
import static io.reanchor.server.infra.Json.yes;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import io.reanchor.server.revision.Revisions;
import java.util.Set;
import org.springframework.stereotype.Service;

@Service
public class Grants {
    private final Store db;
    private final Revisions revisions;
    private final Planner planner;

    public Grants(Store db, Revisions revisions, Planner planner) {
        this.planner = planner;
        this.db = db;
        this.revisions = revisions;
    }

    public ObjectNode grant(ObjectNode body) {
        String taskId = key(body, "taskId");
        ObjectNode task = revisions.task(taskId);
        String mode = text(body, "mode", 16);
        require(Set.of("once", "schedule").contains(mode), "授权类型错误");
        check(yes(body, "confirmed"), "CONFIRMATION_REQUIRED", "请确认风险和授权范围");
        String digest = text(body, "pathDigest", 64);
        check(digest.equals(task.path("pathDigest").asText()), "GRANT_STALE", "授权路径已变化");
        if (body.hasNonNull("envId")) require(task.get("envId").equals(body.get("envId")), "环境不匹配");
        db.write(
                "update grant_record set state='REVOKED',revoked_at=? where task_id=? and mode=? and state='ACTIVE'",
                db.now(),
                taskId,
                mode);
        var grant = issue(task, mode, digest);
        if (body.hasNonNull("riskReview")) {
            var review = body.get("riskReview");
            validateRiskReview(task, review);
            db.write("update grant_record set risk_review_json=? where id=?", review.toString(), key(grant, "id"));
            grant.set("riskReview", review);
        }
        return grant;
    }

    private static void validateRiskReview(ObjectNode task, JsonNode review) {
        require(review.isArray() && review.size() == task.path("steps").size(), "风险清单须覆盖每一步");
        int ordinal = 1;
        for (var item : review) {
            require(
                    item.path("stepNo").asInt() == ordinal++
                            && Set.of("read", "possibleWrite", "unknown")
                                    .contains(item.path("risk").asText()),
                    "风险清单需要按步骤编号提交");
        }
    }

    public ObjectNode issue(ObjectNode task, String mode, String digest) {
        String grantId = id();
        db.write(
                """
            insert into grant_record(id,task_id,env_id,path_digest,mode,state,issued_at)
            values(?,?,?,?,?,'ACTIVE',?)
            """,
                grantId,
                key(task, "taskId"),
                key(task, "envId"),
                unhex(digest),
                mode,
                db.now());
        return db.one("select * from grant_record where id=?", grantId).put("grantId", grantId);
    }

    public ObjectNode revoke(String id) {
        db.write("update grant_record set state='REVOKED',revoked_at=? where id=? and state='ACTIVE'", db.now(), id);
        return db.one("select * from grant_record where id=?", id).put("grantId", id);
    }

    /** Claim and authorization are atomic in the caller's transaction under the browser control lock. */
    public void consume(ObjectNode snapshot, String trigger, String grantId, String runId) {
        String taskId = key(snapshot, "taskId");
        String mode =
                switch (trigger) {
                    case "schedule" -> "schedule";
                    case "validation" -> "validation";
                    default -> "once";
                };
        if (mode.equals("schedule")) {
            planner.scanDue();
            check(
                    db.maybe("select task_id from pending_run where task_id=? for update", taskId)
                            .isPresent(),
                    "NOT_DUE",
                    "当前没有待领取的定时检查");
        }
        ObjectNode grant = db.one("select * from grant_record where id=? for update", grantId);
        check(
                grant.get("state").asText().equals("ACTIVE")
                        && grant.get("taskId").asText().equals(taskId)
                        && grant.get("envId").equals(snapshot.get("envId"))
                        && grant.get("pathDigest").equals(snapshot.get("pathDigest"))
                        && grant.get("mode").asText().equals(mode),
                "GRANT_STALE",
                "授权失效或范围不符");
        if (grant.hasNonNull("riskReview")) snapshot.set("riskReview", grant.get("riskReview"));
        if (mode.equals("schedule")) db.write("delete from pending_run where task_id=?", taskId);
        else db.write("update grant_record set state='CONSUMED',consumed_run=? where id=?", runId, grantId);
    }
}
