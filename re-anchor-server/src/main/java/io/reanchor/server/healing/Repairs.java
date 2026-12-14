package io.reanchor.server.healing;

import static io.reanchor.server.infra.Json.array;
import static io.reanchor.server.infra.Json.hex;
import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.sha;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Json.yes;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;
import static io.reanchor.server.infra.Problem.revision;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import io.reanchor.server.replay.Execution;
import io.reanchor.server.replay.RunRecords;
import io.reanchor.server.revision.Fingerprint;
import io.reanchor.server.revision.Revisions;
import io.reanchor.server.scheduler.Grants;
import java.util.Optional;
import java.util.Set;
import org.springframework.stereotype.Service;

@Service
public class Repairs {
    private final Store db;
    private final Execution execution;
    private final RunRecords records;
    private final Revisions revisions;
    private final Grants grants;

    public Repairs(Store db, Execution execution, Revisions revisions, Grants grants, RunRecords records) {
        this.records = records;
        this.db = db;
        this.execution = execution;
        this.revisions = revisions;
        this.grants = grants;
    }

    public ObjectNode eligible(String id) {
        var run = records.get(id);
        RepairPolicy.requireLocatorFailure(run);
        revision(
                run.path("revision").asInt(),
                revisions.task(key(run, "taskId")).get("activeRev").asInt());
        return run;
    }

    public ObjectNode create(ObjectNode body) {
        var run = eligible(key(body, "runId"));
        String position = RepairPolicy.validateProposal(run, body);
        JsonNode fingerprint = body.path("fingerprint");
        JsonNode diff = body.has("diff") ? body.get("diff") : obj();
        byte[] incident = RepairPolicy.incidentKey(run, body, position, diff);
        byte[] candidate = sha(fingerprint);
        var active = existingProposal(incident, candidate, yes(body, "explicitRetry"));
        if (active.isPresent()) return active.get();
        var id = id();
        db.write(
                """
            insert into repair(id,task_id,run_id,base_revision,position_key,incident_key,candidate_hash,
            fingerprint_json,diff_json,status,created_at) values(?,?,?,?,?,?,?,?,?,'PENDING',?)
            """,
                id,
                key(run, "taskId"),
                key(run, "runId"),
                run.get("revision").asInt(),
                position,
                incident,
                candidate,
                fingerprint.toString(),
                diff.toString(),
                db.now());
        return get(id);
    }

    private Optional<ObjectNode> existingProposal(byte[] incident, byte[] candidate, boolean explicitRetry) {
        for (var old : db.rows("select * from repair where incident_key=? order by created_at desc", incident)) {
            if (Set.of("PENDING", "VERIFIED", "VALIDATING")
                    .contains(old.get("status").asText())) return Optional.of(get(key(old, "id")));
            if (old.get("status").asText().equals("REJECTED")
                    && old.get("candidateHash").asText().equals(hex(candidate)))
                check(explicitRetry, "CANDIDATE_REJECTED", "该建议已被拒绝");
        }
        return Optional.empty();
    }

    public ObjectNode get(String id) {
        return db.one("select * from repair where id=?", id).put("repairId", id);
    }

    public ArrayNode list(String taskId) {
        var rows = taskId == null
                ? db.rows("select * from repair order by created_at desc")
                : db.rows("select * from repair where task_id=? order by created_at desc", taskId);
        var result = array();
        for (var row : rows) result.add(row.put("repairId", key(row, "id")));
        return result;
    }

    private ObjectNode proposed(ObjectNode repair) {
        String taskId = key(repair, "taskId");
        int base = repair.get("baseRevision").asInt();
        revision(base, revisions.task(taskId).get("activeRev").asInt());
        var snapshot = revisions.snapshot(taskId, base);
        var original = RepairPolicy.original(snapshot, key(repair, "positionKey"));
        original.removeAll();
        original.setAll((ObjectNode) repair.get("fingerprint"));
        snapshot.put("pathDigest", hex(sha(Fingerprint.path(snapshot))));
        return snapshot;
    }

    public ObjectNode validate(String id, ObjectNode body) {
        var repair = get(id);
        check(yes(body, "confirmed"), "CONFIRMATION_REQUIRED", "请确认临时验证授权及动作风险");
        var snapshot = proposed(repair);
        check(Set.of("PENDING", "VERIFIED").contains(key(repair, "status")), "INVALID_STATE", "修复不可验证");
        var grant = grants.issue(snapshot, "validation", key(snapshot, "pathDigest"));
        var run = execution.start(body, snapshot, "validation", key(grant, "id"), id);
        db.write("update repair set status='VALIDATING',proof_run_id=null where id=?", id);
        return run;
    }

    public ObjectNode decide(String id, ObjectNode body) {
        var repair = get(id);
        check(yes(body, "confirmed"), "CONFIRMATION_REQUIRED", "请明确确认修复决定");
        String decision = text(body, "decision", 12);
        if (decision.equals("reject")) {
            check(
                    db.write("update repair set status='REJECTED' where id=? and status in ('PENDING','VERIFIED')", id)
                            == 1,
                    "INVALID_STATE",
                    "当前状态不可拒绝");
        } else {
            require(decision.equals("accept"), "决定无效");
            var snapshot = proposed(repair);
            check(
                    repair.get("status").asText().equals("VERIFIED") && repair.hasNonNull("proofRunId"),
                    "EVIDENCE_REQUIRED",
                    "应先从入口完整复验该候选");
            var run = records.get(key(repair, "proofRunId"));
            check(
                    id.equals(run.path("repairId").asText())
                            && run.get("status").asText().equals("SUCCEEDED")
                            && hex(sha(RepairPolicy.original(run, key(repair, "positionKey"))))
                                    .equals(repair.get("candidateHash").asText()),
                    "EVIDENCE_REQUIRED",
                    "复验凭据不匹配");
            int rev = revisions.append(
                    key(repair, "taskId"), repair.get("baseRevision").asInt(), snapshot, "REPAIR", null, null);
            db.write("update repair set status='ACCEPTED',published_rev=? where id=?", rev, id);
        }
        return get(id);
    }
}
