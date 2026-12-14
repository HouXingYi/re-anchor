package io.reanchor.server.replay;

import static io.reanchor.server.infra.Json.identifier;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.number;
import static io.reanchor.server.infra.Json.only;
import static io.reanchor.server.infra.Json.yes;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import io.reanchor.server.revision.Coverage;
import io.reanchor.server.scheduler.Planner;
import org.springframework.stereotype.Service;

/** Computes and persists terminal state under the caller's control-slot transaction. */
@Service
class RunCompletion {
    private static final int MAX_HITS = 1_000_000;
    private final Store db;
    private final Planner planner;

    RunCompletion(Store db, Planner planner) {
        this.db = db;
        this.planner = planner;
    }

    private record Outcome(
            String status, String reason, int step, boolean targetChecked, Integer hits, String decision) {}

    void finish(ObjectNode run, String requestedStatus, ObjectNode body) {
        String runId = key(run, "runId");
        boolean pending = db.maybe("select step_no from run_step where run_id=? and status<>'VERIFIED'", runId)
                .isPresent();
        Outcome outcome = evaluate(run, requestedStatus, body, pending);
        recordObservation(run, outcome, body.path("observation"));

        // Fold deadlines into the existing scheduled run before marking it terminal.
        if ("schedule".equals(run.path("trigger").asText())) planner.scanDue();
        db.write(
                """
            update replay_run set status=?,reason_code=?,step_no=?,target_checked=?,hit_count=?,ended_at=?,result_json=? where id=?
            """,
                outcome.status(),
                outcome.reason(),
                outcome.step() == 0 ? null : outcome.step(),
                outcome.targetChecked(),
                outcome.hits(),
                db.now(),
                only(body, "observation", "message", "decision", "historyPassed")
                        .toString(),
                runId);
        if (run.hasNonNull("repairId")) recordValidation(run, body, outcome);
        if (!"OUTCOME_UNKNOWN".equals(outcome.status()))
            db.write("update browser_control set active_run=null where id=1");
    }

    private static Outcome evaluate(ObjectNode run, String status, ObjectNode body, boolean pending) {
        boolean checked = yes(body, "targetChecked");
        Integer hits = checked ? number(body, "hitCount", 0, MAX_HITS) : null;
        int total = run.path("steps").size();
        int step = body.path("stepNo").asInt(run.path("stepNo").asInt(0));
        require(step >= 0 && step <= total, "失败步骤号无效");
        String reason = body.path("reasonCode").asText(null);
        if (reason != null) identifier(reason);
        var observation = body.path("observation");
        String decision =
                observation.path("decision").asText(body.path("decision").asText(""));

        // Until an outstanding action is verified, neither success nor cancellation proves its effect.
        if (pending) return new Outcome("OUTCOME_UNKNOWN", "UNVERIFIED_ACTION", step, false, null, decision);
        if (checked || "SUCCEEDED".equals(status)) {
            check(checked && run.path("stepEvents").size() == total, "INCOMPLETE_PATH", "到达目标之前必须依次核验全部前置动作");
        }
        if ("SUCCEEDED".equals(status)) {
            verifySuccess(run.path("fingerprint"), observation, decision, hits);
        }
        return new Outcome(status, reason, step, checked, hits, decision);
    }

    private static void verifySuccess(JsonNode fingerprint, JsonNode observation, String decision, int hits) {
        boolean matched = hits > 0 && decision.equals("matched");
        boolean confirmedEmpty = hits == 0
                && decision.equals("empty")
                && "requireEvidence".equals(fingerprint.at("/verify/empty").asText());
        check(matched || confirmedEmpty, "INVALID_STATE", "未证明目标符合意图");

        String cardinality = fingerprint.at("/target/cardinality").asText();
        if (cardinality.equals("one")) check(hits == 1, "INVALID_STATE", "单项需要唯一对象");
        if (cardinality.equals("onePerUnit")) {
            check(Coverage.consistent(observation.path("verification"), hits), "INVALID_STATE", "整组对象覆盖不完整");
        }
        check(
                observation.path("missingUnits").isEmpty()
                        && observation.path("conflicts").isEmpty(),
                "INVALID_STATE",
                "目标有漏选或冲突");
    }

    private void recordObservation(ObjectNode run, Outcome outcome, JsonNode observation) {
        if (!observation.isObject()) return;
        String position = outcome.targetChecked()
                ? "target"
                : run.path("steps").path(outcome.step() - 1).path("id").asText("step-" + outcome.step());
        require(outcome.decision().length() <= 64, "验证结论无效");
        db.write(
                "insert into match_observation(run_id,position_key,attempt,baseline_rev,decision,observation_json) values(?,?,1,?,?,?)",
                key(run, "runId"),
                position,
                run.get("revision").asInt(),
                outcome.decision(),
                observation.toString());
    }

    private void recordValidation(ObjectNode run, ObjectNode body, Outcome outcome) {
        boolean passed = outcome.status().equals("SUCCEEDED")
                && outcome.decision().equals("matched")
                && body.path("historyPassed").asBoolean(true);
        db.write(
                "update repair set status=?,proof_run_id=? where id=? and status='VALIDATING'",
                passed ? "VERIFIED" : "PENDING",
                passed ? key(run, "runId") : null,
                key(run, "repairId"));
    }
}
