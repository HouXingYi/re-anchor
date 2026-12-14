package io.reanchor.server.replay;

import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Json.yes;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;
import static io.reanchor.server.infra.Problem.revision;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import io.reanchor.server.revision.Revisions;
import io.reanchor.server.scheduler.Grants;
import java.util.Set;
import org.springframework.stereotype.Service;

/** Claim, pause and complete a replay under the transaction opened by Commands. */
@Service
public class Execution {
    private static final Set<String> TERMINAL =
            Set.of("SUCCEEDED", "FAILED", "CANCELLED", "OUTCOME_UNKNOWN", "INTERRUPTED");
    private final Store db;
    private final Revisions revisions;
    private final Grants grants;
    private final BrowserControl control;
    private final RunRecords records;
    private final RunCompletion completion;

    public Execution(
            Store db,
            Revisions revisions,
            Grants grants,
            BrowserControl control,
            RunRecords records,
            RunCompletion completion) {
        this.db = db;
        this.revisions = revisions;
        this.grants = grants;
        this.control = control;
        this.records = records;
        this.completion = completion;
    }

    public ObjectNode claim(ObjectNode input) {
        String taskId = key(input, "taskId");
        var task = revisions.task(taskId);
        int rev = task.get("activeRev").asInt();
        check(rev > 0, "INVALID_STATE", "任务尚未发布");
        var snapshot = revisions.snapshot(taskId, rev);
        String trigger = input.path("trigger").asText("manual");
        require(Set.of("manual", "schedule").contains(trigger), "未知回放类型");
        return start(input, snapshot, trigger, key(input, "grantId"), null);
    }

    public ObjectNode start(ObjectNode input, ObjectNode snapshot, String trigger, String grantId, String repairId) {
        ObjectNode slot = db.control();
        check(!slot.hasNonNull("activeRun"), "CONTROL_BUSY", "已有运行占用执行权");
        control.requireOwner(slot, input);
        String taskId = key(snapshot, "taskId");
        int rev = snapshot.path("revision").asInt();
        revision(input.path("expectedRev").asInt(rev), rev);
        if (input.hasNonNull("envId")) require(input.get("envId").equals(snapshot.get("envId")), "环境不匹配");

        String runId = id();
        grants.consume(snapshot, trigger, grantId, runId);
        db.write(
                """
            insert into replay_run(id,task_id,env_id,revision,grant_id,repair_id,client_instance_id,workspace_epoch,
            run_trigger,status,target_checked,started_at,snapshot_json)
            values(?,?,?,?,?,?,?,?,?,'RUNNING',false,?,?)
            """,
                runId,
                taskId,
                key(snapshot, "envId"),
                rev,
                grantId,
                repairId,
                key(slot, "clientInstanceId"),
                slot.get("workspaceEpoch").asLong(),
                trigger,
                db.now(),
                snapshot.toString());
        db.write("update browser_control set active_run=?,last_heartbeat=? where id=1", runId, db.now());
        return records.get(runId);
    }

    public ObjectNode transition(String id, ObjectNode body) {
        String target = text(body, "status", 32);
        if (target.equals("REVIEWED")) return review(id, body);
        var run = control.requireActive(id, body);
        String from = run.get("status").asText();
        check(from.equals("RUNNING") || from.equals("PAUSED"), "INVALID_STATE", "运行已结束或待人工复核");
        boolean pause = from.equals("RUNNING") && target.equals("PAUSED");
        boolean resume = from.equals("PAUSED") && target.equals("RUNNING");
        if (pause || resume) {
            db.write("update replay_run set status=? where id=?", target, id);
        } else {
            require(TERMINAL.contains(target), "状态转换无效");
            completion.finish(run, target, body);
        }
        return records.get(id);
    }

    private ObjectNode review(String id, ObjectNode body) {
        var slot = db.control();
        control.requireOwner(slot, body);
        boolean confirmed =
                yes(body, "confirmed") && id.equals(slot.path("activeRun").asText());
        check(confirmed, "INVALID_STATE", "请明确确认未决动作的人工复核结果");
        int updated = db.write("update replay_run set status='REVIEWED' where id=? and status='OUTCOME_UNKNOWN'", id);
        check(updated == 1, "INVALID_STATE", "请明确确认未决动作的人工复核结果");
        db.write("update browser_control set active_run=null where id=1");
        return records.get(id);
    }
}
