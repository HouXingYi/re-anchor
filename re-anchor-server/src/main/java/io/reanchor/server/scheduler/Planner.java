package io.reanchor.server.scheduler;

import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.*;
import io.reanchor.server.revision.Revisions;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.*;

@Service
public class Planner {
    private final Store db;
    private final Revisions revisions;
    public Planner(Store db, Revisions revisions) { this.db = db; this.revisions = revisions; }

    public ObjectNode grant(ObjectNode body) {
        String taskId = key(body, "taskId");
        ObjectNode task = revisions.task(taskId);
        String mode = text(body, "mode", 16);
        require(Set.of("once","schedule").contains(mode), "授权类型错误");
        check(yes(body,"confirmed"), "CONFIRMATION_REQUIRED","请确认风险和授权范围");
        String digest = text(body,"pathDigest",64);
        check(digest.equals(task.path("pathDigest").asText()), "GRANT_STALE", "授权路径已变化");
        if (body.hasNonNull("envId")) require(task.get("envId").equals(body.get("envId")), "环境不匹配");
        db.write("update grant_record set state='REVOKED',revoked_at=? where task_id=? and mode=? and state='ACTIVE'",
            db.now(),taskId,mode);
        var grant = issue(task,mode,digest);
        if (body.hasNonNull("riskReview")) {
            var review = body.get("riskReview");
            require(review.isArray() && review.size() == task.path("steps").size(), "风险清单须覆盖每一步");
            int ordinal = 1;
            for (var item : review) {
                require(item.path("stepNo").asInt() == ordinal++ && Set.of("read","possibleWrite","unknown").contains(item.path("risk").asText()),
                    "风险清单需要按步骤编号提交");
            }
            db.write("update grant_record set risk_review_json=? where id=?", review.toString(), key(grant,"id"));
            grant.set("riskReview",review);
        }
        return grant;
    }

    public ObjectNode issue(ObjectNode task, String mode, String digest) {
        String grantId = id();
        db.write("""
            insert into grant_record(id,task_id,env_id,path_digest,mode,state,issued_at)
            values(?,?,?,?,?,'ACTIVE',?)
            """, grantId, key(task,"taskId"), key(task,"envId"), unhex(digest), mode, db.now());
        return db.one("select * from grant_record where id=?", grantId).put("grantId", grantId);
    }

    public ObjectNode revoke(String id) {
        db.write("update grant_record set state='REVOKED',revoked_at=? where id=? and state='ACTIVE'",db.now(),id);
        return db.one("select * from grant_record where id=?", id).put("grantId",id);
    }

    public ObjectNode configure(String task, ObjectNode body) {
        check(revisions.task(task).path("activeRev").asInt() > 0, "INVALID_STATE","请先发布任务");
        var prior = db.maybe("select * from schedule where task_id=?", task);
        var config = merge(prior.orElseGet(Json::obj), body);
        var zone = ZoneId.of(config.path("zone").asText("Asia/Shanghai"));
        String cadence = config.path("cadence").asText("monthly").toLowerCase(Locale.ROOT);
        int days = cadence.equals("custom") ? number(config,"days",1,3650) : 1;
        LocalDateTime now = LocalDateTime.ofInstant(db.instant(), zone).withNano(0);
        boolean firstDateProvided = body.hasNonNull("anchor");
        LocalDateTime anchor = firstDateProvided ? LocalDateTime.parse(text(body,"anchor",48)) : now;
        var plan = new CalendarPlan(anchor,zone,cadence,days);
        require(body.path("enabled").isBoolean(),"需要明确是否启用定时检查");
        boolean enabled = yes(body, "enabled");
        db.write("delete from pending_run where task_id=?", task);
        db.write("delete from schedule where task_id=?", task);
        db.write("insert into schedule(task_id,cadence,zone,anchor,days,next_at,enabled) values(?,?,?,?,?,?,?)",
            task,cadence,zone.toString(),anchor.toString(),days,Timestamp.from(plan.at(firstDateProvided ? 0 : 1)),enabled);
        scanDue();
        return db.one("select * from schedule where task_id=?", task);
    }

    @Scheduled(fixedDelayString = "${reanchor.scan-ms}")
    @Transactional
    public void scan() {
        db.lockControl();
        scanDue();
    }

    public void scanDue() {
        Instant now = db.instant();
        var due = db.rows("select * from schedule where enabled=true and next_at<=? order by next_at for update", Timestamp.from(now));
        for (ObjectNode row : due) {
            var plan = new CalendarPlan(LocalDateTime.parse(row.get("anchor").asText()),ZoneId.of(row.get("zone").asText()),
                row.get("cadence").asText(), row.get("days").asInt());
            long latest = plan.dueIndex(now);
            String taskId = key(row, "taskId");
            db.write("update schedule set next_at=? where task_id=?",Timestamp.from(plan.at(latest+1)),taskId);
            if (db.maybe("""
                select id from replay_run where task_id=? and run_trigger='schedule'
                and status in ('RUNNING','PAUSED','OUTCOME_UNKNOWN')
                """, taskId).isPresent()) continue;
            var last = Timestamp.from(plan.at(latest));
            if (db.maybe("select task_id from pending_run where task_id=?",taskId).isPresent())
                db.write("update pending_run set last_due=? where task_id=?",last,taskId);
            else db.write("insert into pending_run(task_id,first_due,last_due) values(?,?,?)",
                taskId,Timestamp.from(Instant.parse(row.get("nextAt").asText())),last);
        }
    }

    @Transactional
    public ArrayNode pending() {
        ObjectNode slot = db.lockControl();
        scanDue();
        var result = array();
        for (var row : db.rows("""
            select q.*,t.active_rev as revision,t.env_id,t.name,g.id as grant_id,p.digest as path_digest from pending_run q
            join task t on t.id=q.task_id join revision r on r.task_id=t.id and r.rev=t.active_rev
            join path_revision p on p.id=r.path_id
            left join grant_record g on g.task_id=t.id and g.state='ACTIVE' and g.mode='schedule' and g.path_digest=p.digest
            order by q.first_due,q.task_id
            """)) {
            String reason = null;
            if (!row.hasNonNull("grantId")) reason = "GRANT_STALE";
            else if (slot.hasNonNull("activeRun")) reason = "CONTROL_BUSY";
            else if (!"replay".equals(slot.path("workspace").asText())) reason = "WAITING_REPLAY";
            row.put("blockedReason",reason);
            db.write("update pending_run set blocked_reason=? where task_id=?",reason,key(row,"taskId"));
            result.add(row);
        }
        return result;
    }
}
