package io.reanchor.server.replay;

import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.only;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Json;
import io.reanchor.server.infra.Problem;
import io.reanchor.server.infra.Store;
import org.springframework.stereotype.Service;

/** Records an intent once and accepts its two acknowledgements strictly in order. */
@Service
class StepJournal {
    private static final String INTENT = "DISPATCH_INTENT";
    private static final String SENT = "SENT";
    private static final String VERIFIED = "VERIFIED";
    private final Store db;
    private final BrowserControl control;

    StepJournal(Store db, BrowserControl control) {
        this.db = db;
        this.control = control;
    }

    ObjectNode record(String runId, int stepNo, ObjectNode body) {
        var run = control.requireActive(runId, body);
        String status = run.get("status").asText();
        String event = text(body, "event", 24);
        boolean dispatch = INTENT.equals(event);
        check(status.equals("RUNNING") || (status.equals("PAUSED") && !dispatch), "INVALID_STATE", "当前状态不允许动作");
        require(stepNo > 0 && stepNo <= run.path("steps").size(), "步骤号超出范围");

        var prior = db.maybe("select events_json from run_step where run_id=? and step_no=?", runId, stepNo);
        var events = prior.map(row -> (ArrayNode) row.get("events")).orElseGet(Json::array);
        var evidence = only(body, "event", "evidence", "durationMs", "documentEpoch", "after");
        events.add(evidence.put("at", db.instant().toString()));
        if (dispatch) {
            check(prior.isEmpty(), "STEP_ALREADY_DISPATCHED", "该动作已登记，请勿重复执行");
            recordIntent(run, stepNo, events);
        } else {
            acknowledge(runId, stepNo, event, events);
        }
        db.write("update replay_run set step_no=? where id=?", stepNo, runId);
        return obj().put("runId", runId)
                .put("stepNo", stepNo)
                .put("status", event)
                .put("dispatchAllowed", dispatch);
    }

    private void recordIntent(ObjectNode run, int stepNo, ArrayNode events) {
        String runId = key(run, "runId");
        if (stepNo > 1) {
            boolean previousVerified = db.maybe(
                            "select step_no from run_step where run_id=? and step_no=? and status='VERIFIED'",
                            runId,
                            stepNo - 1)
                    .isPresent();
            check(previousVerified, "STEP_OUT_OF_ORDER", "上一动作未核验");
        }
        var grant = db.one("select * from grant_record where id=?", key(run, "grantId"));
        boolean validGrant = grant.get("state").asText().equals("ACTIVE")
                || runId.equals(grant.path("consumedRun").asText());
        check(validGrant && grant.get("pathDigest").equals(run.get("pathDigest")), "GRANT_STALE", "动作授权失效");
        db.write(
                "insert into run_step(run_id,step_no,status,events_json,updated_at) values(?,?,?,?,?)",
                runId,
                stepNo,
                INTENT,
                events.toString(),
                db.now());
    }

    private void acknowledge(String runId, int stepNo, String event, ArrayNode events) {
        String expected =
                switch (event) {
                    case SENT -> INTENT;
                    case VERIFIED -> SENT;
                    default -> throw new Problem(422, "INVALID_INPUT", "未知动作回执");
                };
        int updated = db.write(
                "update run_step set status=?,events_json=?,updated_at=? where run_id=? and step_no=? and status=?",
                event,
                events.toString(),
                db.now(),
                runId,
                stepNo,
                expected);
        check(updated == 1, "STEP_OUT_OF_ORDER", "回执顺序不正确");
    }
}
