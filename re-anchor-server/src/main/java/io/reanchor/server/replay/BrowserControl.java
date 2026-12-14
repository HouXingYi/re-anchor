package io.reanchor.server.replay;

import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import io.reanchor.server.scheduler.Planner;
import java.time.Instant;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** The single browser lease survives pauses. A new client can review an uncertain result only. */
@Service
public class BrowserControl {
    private static final Set<String> WORKSPACES = Set.of("browse", "replay", "testing", "cases");
    private final Store db;
    private final Planner planner;
    private final RunRecords records;
    private final RunCompletion completion;
    private final long leaseSeconds;

    public BrowserControl(
            Store db,
            Planner planner,
            RunRecords records,
            RunCompletion completion,
            @Value("${reanchor.lease-seconds}") long leaseSeconds) {
        this.db = db;
        this.planner = planner;
        this.records = records;
        this.completion = completion;
        this.leaseSeconds = leaseSeconds;
    }

    private boolean expired(ObjectNode slot) {
        return !slot.hasNonNull("lastHeartbeat")
                || Instant.parse(slot.get("lastHeartbeat").asText())
                        .plusSeconds(leaseSeconds)
                        .isBefore(db.instant());
    }

    @Transactional
    @EventListener(ApplicationReadyEvent.class)
    public void restart() {
        var slot = db.lockControl();
        if (slot.hasNonNull("activeRun")) interrupt(key(slot, "activeRun"));
        db.write("update browser_control set workspace=null,last_heartbeat=null where id=1");
    }

    @Transactional
    @Scheduled(fixedDelayString = "${reanchor.scan-ms}")
    public void expire() {
        var slot = db.lockControl();
        if (slot.hasNonNull("activeRun") && expired(slot)) interrupt(key(slot, "activeRun"));
    }

    private void interrupt(String id) {
        var run = records.get(id);
        if (!run.get("status").asText().equals("OUTCOME_UNKNOWN"))
            completion.finish(run, "INTERRUPTED", obj().put("reasonCode", "CLIENT_DISCONNECTED"));
    }

    public ObjectNode heartbeat(ObjectNode body) {
        ObjectNode slot = db.control();
        String client = key(body, "clientInstanceId");
        String workspace = text(body, "workspace", 24);
        require(WORKSPACES.contains(workspace), "未知工作区");
        require(
                body.path("workspaceEpoch").isIntegralNumber()
                        && body.path("workspaceEpoch").asLong() >= 0,
                "工作区代次无效");
        long epoch = body.get("workspaceEpoch").asLong();
        boolean same = client.equals(slot.path("clientInstanceId").asText());
        boolean sameEpoch = epoch == slot.path("workspaceEpoch").asLong();
        if (same && slot.hasNonNull("workspace")) {
            check(
                    epoch > slot.path("workspaceEpoch").asLong()
                            || (sameEpoch
                                    && workspace.equals(slot.path("workspace").asText())),
                    "CONTROL_STALE",
                    "工作区代次已失效");
        }
        verifySwitch(slot, same && sameEpoch && workspace.equals("replay"));
        db.write(
                "update browser_control set client_instance_id=?,workspace_epoch=?,workspace=?,last_heartbeat=? where id=1",
                client,
                epoch,
                workspace,
                db.now());
        planner.scanDue();
        return db.control();
    }

    private void verifySwitch(ObjectNode slot, boolean continuingReplay) {
        if (!slot.hasNonNull("activeRun")) return;
        String running = key(slot, "activeRun");
        // Preserve the occupied slot for review even when its original process is gone.
        var status = db.one("select status from replay_run where id=?", running)
                .path("status")
                .asText();
        if ("OUTCOME_UNKNOWN".equals(status)) return;
        if (expired(slot)) interrupt(running);
        else check(continuingReplay, "CONTROL_BUSY", "执行或暂停时不能更换控制权");
    }

    void requireOwner(ObjectNode slot, ObjectNode input) {
        check(
                "replay".equals(slot.path("workspace").asText())
                        && !expired(slot)
                        && key(input, "clientInstanceId")
                                .equals(slot.path("clientInstanceId").asText())
                        && input.path("workspaceEpoch").asLong(-1)
                                == slot.path("workspaceEpoch").asLong(),
                "CONTROL_STALE",
                "需要当前回放工作区的执行权");
    }

    ObjectNode requireActive(String id, ObjectNode body) {
        var slot = db.control();
        check(id.equals(slot.path("activeRun").asText()), "CONTROL_STALE", "运行已失去执行权");
        requireOwner(slot, body);
        var run = records.get(id);
        check(
                run.get("clientInstanceId").equals(slot.get("clientInstanceId"))
                        && run.get("workspaceEpoch").asLong()
                                == slot.get("workspaceEpoch").asLong(),
                "CONTROL_STALE",
                "运行所属实例已变化");
        db.write("update browser_control set last_heartbeat=? where id=1", db.now());
        return run;
    }

    @Transactional
    public ObjectNode recovery() {
        var slot = db.lockControl();
        var result = obj();
        result.set("control", slot);
        if (slot.hasNonNull("activeRun")) result.set("activeRun", records.get(key(slot, "activeRun")));
        result.set("pendingRuns", planner.pending());
        result.set(
                "repairs",
                db.list("select id,task_id,status from repair where status in ('PENDING','VALIDATING','VERIFIED')"));
        return result;
    }
}
