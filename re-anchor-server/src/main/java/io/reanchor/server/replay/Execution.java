package io.reanchor.server.replay;

import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.*;
import io.reanchor.server.revision.Revisions;
import io.reanchor.server.scheduler.Planner;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.time.Instant;
import java.util.*;
import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.*;

@Service
public class Execution {
    private final Store db;
    private final Revisions revisions;
    private final Planner planner;
    private final long leaseSeconds;

    public Execution(Store db, Revisions revisions, Planner planner, @Value("${reanchor.lease-seconds}") long leaseSeconds) {
        this.db = db; this.revisions = revisions; this.planner = planner; this.leaseSeconds = leaseSeconds;
    }

    private boolean expired(ObjectNode slot) {
        return !slot.hasNonNull("lastHeartbeat") ||
            Instant.parse(slot.get("lastHeartbeat").asText()).plusSeconds(leaseSeconds).isBefore(db.instant());
    }

    @Transactional
    @EventListener(ApplicationReadyEvent.class)
    public void restart() {
        var slot = db.lockControl();
        if (slot.hasNonNull("activeRun")) interrupt(key(slot,"activeRun"));
        db.write("update browser_control set workspace=null,last_heartbeat=null where id=1");
    }

    @Transactional
    @Scheduled(fixedDelayString = "${reanchor.scan-ms}")
    public void expire() {
        var slot = db.lockControl();
        if (slot.hasNonNull("activeRun") && expired(slot)) interrupt(key(slot,"activeRun"));
    }

    private void interrupt(String id) {
        var run = get(id);
        if (!run.get("status").asText().equals("OUTCOME_UNKNOWN"))
            finish(run, "INTERRUPTED", obj().put("reasonCode","CLIENT_DISCONNECTED"));
    }

    public ObjectNode heartbeat(ObjectNode body) {
        ObjectNode slot = db.control();
        String client = key(body,"clientInstanceId");
        String workspace = text(body,"workspace",24);
        require(Set.of("browse","replay","testing","cases").contains(workspace), "未知工作区");
        require(body.path("workspaceEpoch").isIntegralNumber() && body.path("workspaceEpoch").asLong() >= 0, "工作区代次无效");
        long epoch = body.get("workspaceEpoch").asLong();
        boolean same = client.equals(slot.path("clientInstanceId").asText());
        boolean sameEpoch = epoch == slot.path("workspaceEpoch").asLong();
        if (same && slot.hasNonNull("workspace")) {
            check(epoch > slot.path("workspaceEpoch").asLong() || (sameEpoch && workspace.equals(slot.path("workspace").asText())),
                "CONTROL_STALE","工作区代次已失效");
        }
        if (slot.hasNonNull("activeRun")) {
            String running = key(slot,"activeRun");
            // An uncertain result pins the run, not the dead client's workspace. The new
            // instance can enter review, but start() is still blocked until confirmation.
            String status = db.one("select status from replay_run where id=?",running).get("status").asText();
            if (!"OUTCOME_UNKNOWN".equals(status)) {
                if (expired(slot)) interrupt(running);
                else check(same && sameEpoch && workspace.equals("replay"),"CONTROL_BUSY","执行或暂停时不能更换控制权");
            }
        }
        db.write("update browser_control set client_instance_id=?,workspace_epoch=?,workspace=?,last_heartbeat=? where id=1",
            client,epoch,workspace,db.now());
        planner.scanDue();
        return db.control();
    }

    private void owner(ObjectNode slot, ObjectNode input) {
        check("replay".equals(slot.path("workspace").asText()) && !expired(slot)
            && key(input,"clientInstanceId").equals(slot.path("clientInstanceId").asText())
            && input.path("workspaceEpoch").asLong(-1) == slot.path("workspaceEpoch").asLong(),
            "CONTROL_STALE", "需要当前回放工作区的执行权");
    }

    public ObjectNode claim(ObjectNode input) {
        String taskId = key(input,"taskId");
        var task = revisions.task(taskId);
        int rev = task.get("activeRev").asInt();
        check(rev > 0, "INVALID_STATE","任务尚未发布");
        var snapshot = revisions.snapshot(taskId,rev);
        String trigger = input.path("trigger").asText("manual");
        require(Set.of("manual","schedule").contains(trigger), "未知回放类型");
        return start(input, snapshot, trigger, key(input,"grantId"), null);
    }

    public ObjectNode start(ObjectNode input, ObjectNode snapshot, String trigger, String grantId, String repairId) {
        ObjectNode slot = db.control();
        check(!slot.hasNonNull("activeRun"), "CONTROL_BUSY","已有运行占用执行权");
        owner(slot,input);
        String taskId = key(snapshot,"taskId");
        int rev = snapshot.path("revision").asInt();
        revision(input.path("expectedRev").asInt(rev),rev);
        if (input.hasNonNull("envId")) require(input.get("envId").equals(snapshot.get("envId")), "环境不匹配");
        String mode = switch(trigger) {
            case "schedule" -> "schedule";
            case "validation" -> "validation";
            default -> "once";
        };
        if (mode.equals("schedule")) {
            planner.scanDue();
            check(db.maybe("select task_id from pending_run where task_id=? for update",taskId).isPresent(),
                "NOT_DUE","当前没有待领取的定时检查");
        }
        ObjectNode grant = db.one("select * from grant_record where id=? for update",grantId);
        check(grant.get("state").asText().equals("ACTIVE") && grant.get("taskId").asText().equals(taskId)
            && grant.get("envId").equals(snapshot.get("envId")) && grant.get("pathDigest").equals(snapshot.get("pathDigest"))
            && grant.get("mode").asText().equals(mode), "GRANT_STALE", "授权失效或范围不符");
        if (grant.hasNonNull("riskReview")) snapshot.set("riskReview", grant.get("riskReview"));
        String runId = id();
        if (mode.equals("schedule")) db.write("delete from pending_run where task_id=?",taskId);
        else db.write("update grant_record set state='CONSUMED',consumed_run=? where id=?",runId,grantId);
        db.write("""
            insert into replay_run(id,task_id,env_id,revision,grant_id,repair_id,client_instance_id,workspace_epoch,
            run_trigger,status,target_checked,started_at,snapshot_json)
            values(?,?,?,?,?,?,?,?,?,'RUNNING',false,?,?)
            """, runId,taskId,key(snapshot,"envId"),rev,grantId,repairId,key(slot,"clientInstanceId"),
            slot.get("workspaceEpoch").asLong(),trigger,db.now(),snapshot.toString());
        db.write("update browser_control set active_run=?,last_heartbeat=? where id=1",runId,db.now());
        return get(runId);
    }

    public ObjectNode get(String id) {
        var run = db.one("select * from replay_run where id=?",id);
        var snapshot = (ObjectNode)run.remove("snapshot");
        snapshot.remove("revision");
        run.setAll(snapshot);
        run.put("runId",id);
        run.set("trigger",run.remove("runTrigger"));
        run.put("total",run.path("steps").size());
        if (run.hasNonNull("result")) run.setAll(only(run.path("result"),"observation","message","decision"));
        run.set("finishedAt", run.get("endedAt"));
        run.set("stepEvents",db.list("select * from run_step where run_id=? order by step_no",id));
        return run;
    }

    public ArrayNode history(String taskId) {
        var rows = taskId == null ? db.rows("select id from replay_run order by started_at desc limit 200")
            : db.rows("select id from replay_run where task_id=? order by started_at desc limit 200",taskId);
        var out = array();
        for (var row : rows) {
            var item = get(key(row,"id"));
            item.remove(List.of("stepEvents","steps","fingerprint","result"));
            out.add(item);
        }
        return out;
    }

    private ObjectNode active(String id, ObjectNode body) {
        var slot = db.control();
        check(id.equals(slot.path("activeRun").asText()), "CONTROL_STALE", "运行已失去执行权");
        owner(slot,body);
        var run = get(id);
        check(run.get("clientInstanceId").equals(slot.get("clientInstanceId"))
            && run.get("workspaceEpoch").asLong() == slot.get("workspaceEpoch").asLong(),
            "CONTROL_STALE","运行所属实例已变化");
        db.write("update browser_control set last_heartbeat=? where id=1",db.now());
        return run;
    }

    public ObjectNode step(String id, int no, ObjectNode body) {
        var run = active(id,body);
        String status = run.get("status").asText();
        String event = text(body,"event",24);
        boolean dispatch = event.equals("DISPATCH_INTENT");
        check(status.equals("RUNNING") || (status.equals("PAUSED") && !dispatch),"INVALID_STATE","当前状态不允许动作");
        require(no > 0 && no <= run.path("steps").size(),"步骤号超出范围");
        var prior = db.maybe("select status,events_json from run_step where run_id=? and step_no=?",id,no);
        var events = prior.map(row -> (ArrayNode) row.get("events")).orElseGet(Json::array);
        var evidence = only(body,"event","evidence","durationMs","documentEpoch","after");
        events.add(evidence.put("at",db.instant().toString()));
        if (dispatch) {
            check(prior.isEmpty(),"STEP_ALREADY_DISPATCHED","该动作已登记，请勿重复执行");
            if (no > 1) check(db.maybe("select step_no from run_step where run_id=? and step_no=? and status='VERIFIED'",id,no-1)
                .isPresent(),"STEP_OUT_OF_ORDER","上一动作未核验");
            var grant = db.one("select * from grant_record where id=?",key(run,"grantId"));
            check(grant.get("pathDigest").equals(run.get("pathDigest"))
                && (grant.get("state").asText().equals("ACTIVE") || id.equals(grant.path("consumedRun").asText())),
                "GRANT_STALE","动作授权失效");
            db.write("insert into run_step(run_id,step_no,status,events_json,updated_at) values(?,?,?,?,?)",id,no,event,events.toString(),db.now());
        } else {
            String expected = switch(event) {
                case "SENT" -> "DISPATCH_INTENT";
                case "VERIFIED" -> "SENT";
                default -> throw new Problem(422,"INVALID_INPUT","未知动作回执");
            };
            check(db.write("update run_step set status=?,events_json=?,updated_at=? where run_id=? and step_no=? and status=?",
                event,events.toString(),db.now(),id,no,expected) == 1,"STEP_OUT_OF_ORDER","回执顺序不正确");
        }
        db.write("update replay_run set step_no=? where id=?",no,id);
        return obj().put("runId",id).put("stepNo",no).put("status",event).put("dispatchAllowed",dispatch);
    }

    public ObjectNode transition(String id, ObjectNode body) {
        String target = text(body,"status",32);
        if (target.equals("REVIEWED")) {
            var slot = db.control();
            owner(slot,body);
            check(yes(body,"confirmed") && id.equals(slot.path("activeRun").asText()) &&
                db.write("update replay_run set status='REVIEWED' where id=? and status='OUTCOME_UNKNOWN'",id) == 1,
                "INVALID_STATE","请明确确认未决动作的人工复核结果");
            db.write("update browser_control set active_run=null where id=1");
            return get(id);
        }
        var run = active(id,body);
        String from = run.get("status").asText();
        check(Set.of("RUNNING","PAUSED").contains(from),"INVALID_STATE","运行已结束或待人工复核");
        if ((target.equals("PAUSED") && from.equals("RUNNING")) || (target.equals("RUNNING") && from.equals("PAUSED"))) {
            db.write("update replay_run set status=? where id=?",target,id);
        } else {
            require(Set.of("SUCCEEDED","FAILED","CANCELLED","OUTCOME_UNKNOWN","INTERRUPTED").contains(target),"状态转换无效");
            finish(run,target,body);
        }
        return get(id);
    }

    private void finish(ObjectNode run, String target, ObjectNode body) {
        String id = key(run,"runId");
        boolean pending = db.maybe("select step_no from run_step where run_id=? and status<>'VERIFIED'",id).isPresent();
        boolean checked = yes(body,"targetChecked");
        Integer hits = checked ? number(body,"hitCount",0,1000000) : null;
        int total = run.path("steps").size();
        int no = body.path("stepNo").asInt(run.path("stepNo").asInt(0));
        require(no >= 0 && no <= total, "失败步骤号无效");
        String reason = body.path("reasonCode").asText(null);
        if (reason != null) identifier(reason);
        if (pending) {
            target = "OUTCOME_UNKNOWN";
            reason = "UNVERIFIED_ACTION";
            checked = false;
            hits = null;
        }
        if (checked || target.equals("SUCCEEDED")) {
            check(checked && run.path("stepEvents").size() == total && !pending,
                "INCOMPLETE_PATH","到达目标之前必须依次核验全部前置动作");
        }
        var observation = body.path("observation");
        String decision = observation.path("decision").asText(body.path("decision").asText(""));
        if (target.equals("SUCCEEDED")) {
            check((hits > 0 && decision.equals("matched")) ||
                (hits == 0 && decision.equals("empty") && "requireEvidence".equals(run.at("/fingerprint/verify/empty").asText())),
                "INVALID_STATE","未证明目标符合意图");
            if (run.at("/fingerprint/target/cardinality").asText().equals("one"))
                check(hits == 1,"INVALID_STATE","单项需要唯一对象");
            var verification = observation.path("verification");
            if (run.at("/fingerprint/target/cardinality").asText().equals("onePerUnit") && verification.hasNonNull("unitCount")) {
                var covered = new HashSet<String>();
                verification.path("coveredUnits").forEach(v -> covered.add(v.asText()));
                check(verification.get("unitCount").asInt() == hits && covered.size() == hits &&
                    verification.path("coveredUnits").size() == hits, "INVALID_STATE", "整组对象覆盖不完整");
            }
            check(observation.path("missingUnits").isEmpty() && observation.path("conflicts").isEmpty(),
                "INVALID_STATE","目标有漏选或冲突");
        }
        if (observation.isObject()) {
            String position = checked ? "target" : run.path("steps").path(no-1).path("id").asText("step-" + no);
            require(decision.length() <= 64, "验证结论无效");
            db.write("insert into match_observation(run_id,position_key,attempt,baseline_rev,decision,observation_json) values(?,?,1,?,?,?)",
                id,position,run.get("revision").asInt(),decision,observation.toString());
        }
        if (run.path("trigger").asText().equals("schedule")) planner.scanDue();
        db.write("""
            update replay_run set status=?,reason_code=?,step_no=?,target_checked=?,hit_count=?,ended_at=?,result_json=? where id=?
            """,target,reason,no == 0 ? null : no,checked,hits,db.now(),
            only(body,"observation","message","decision","historyPassed").toString(),id);
        if (run.hasNonNull("repairId")) {
            boolean passed = target.equals("SUCCEEDED") && decision.equals("matched") && body.path("historyPassed").asBoolean(true);
            db.write("update repair set status=?,proof_run_id=? where id=? and status='VALIDATING'",
                passed ? "VERIFIED" : "PENDING",passed ? id : null,key(run,"repairId"));
        }
        if (!target.equals("OUTCOME_UNKNOWN")) db.write("update browser_control set active_run=null where id=1");
    }

    @Transactional
    public ObjectNode recovery() {
        var slot = db.lockControl();
        var result = obj();
        result.set("control",slot);
        if (slot.hasNonNull("activeRun")) result.set("activeRun", get(key(slot,"activeRun")));
        result.set("pendingRuns",planner.pending());
        result.set("repairs",db.list("select id,task_id,status from repair where status in ('PENDING','VALIDATING','VERIFIED')"));
        return result;
    }
}
