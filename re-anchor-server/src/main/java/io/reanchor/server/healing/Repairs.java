package io.reanchor.server.healing;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.*;
import io.reanchor.server.replay.Execution;
import io.reanchor.server.revision.*;
import io.reanchor.server.scheduler.Planner;
import org.springframework.stereotype.Service;
import java.util.*;
import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.*;

@Service
public class Repairs {
    private final Store db;
    private final Execution execution;
    private final Revisions revisions;
    private final Planner planner;

    public Repairs(Store db, Execution execution, Revisions revisions, Planner planner) {
        this.db = db; this.execution = execution; this.revisions = revisions; this.planner = planner;
    }

    public ObjectNode eligible(String id) {
        var run = execution.get(id);
        String reason = run.path("reasonCode").asText("");
        check("FAILED".equals(run.path("status").asText()) && !run.hasNonNull("repairId")
            && !Set.of("AUTH_EXPIRED","OBJECT_MISSING","IDENTITY_UNPROVEN","ROOT_UNAVAILABLE","STEP_NOT_FOUND",
                "AMBIGUOUS","COVERAGE_UNPROVEN","BUDGET_EXCEEDED","SCOPE_UNRESOLVED","TIMEOUT","NOT_READY","INVALID_SELECTOR").contains(reason)
            && "mismatch".equals(run.at("/observation/decision").asText(run.path("decision").asText()))
            && !"local".equals(run.at("/observation/source").asText()),
            "REPAIR_NOT_ALLOWED", "必须先证明对象存在并且是定位异常");
        revision(run.path("revision").asInt(),revisions.task(key(run,"taskId")).get("activeRev").asInt());
        return run;
    }

    private static ObjectNode original(ObjectNode snapshot, String position) {
        if (position.equals("target")) return (ObjectNode)snapshot.get("fingerprint");
        for (JsonNode step : snapshot.get("steps")) {
            if (position.equals(step.path("id").asText())) return (ObjectNode)step.get("locator");
        }
        throw new Problem(422,"INVALID_INPUT","失败步骤不存在");
    }

    private static void preserveIntent(ObjectNode before, JsonNode proposed) {
        Fingerprint.validate(proposed);
        var lhs = before.deepCopy();
        var rhs = (ObjectNode)proposed.deepCopy();
        for (var fp : List.of(lhs,rhs)) {
            fp.withObject("/target").remove(List.of("css","signals"));
        }
        check(lhs.equals(rhs), "INTENT_CHANGED", "修复只能替换定位线索，不能改动身份、意图、排除和范围");
        require(!before.equals(proposed), "候选没有变化");
    }

    public ObjectNode create(ObjectNode body) {
        var run = eligible(key(body,"runId"));
        require(yes(body,"objectExists") && yes(body,"contextComplete") && yes(body,"localRecoveryFailed"), "缺少定位异常的证明");
        String position = key(body,"positionKey");
        boolean finalTarget = yes(run,"targetChecked");
        check(finalTarget ? position.equals("target") :
            position.equals(run.path("steps").path(run.path("stepNo").asInt()-1).path("id").asText()),
            "INVALID_STATE", "只能修复本次失败的位置");
        var before = original(run, position);
        JsonNode fp = body.path("fingerprint");
        preserveIntent(before,fp);
        String reason = run.path("reasonCode").asText(body.path("reasonCode").asText("MISMATCH"));
        ObjectNode incident = only(run,"envId","taskId","revision");
        incident.put("position",position).put("reason",reason);
        incident.set("scope",before.get("scope"));
        JsonNode diff = body.has("diff") ? body.get("diff") : obj();
        incident.set("structuralDiff",sanitize(diff));
        byte[] hash = sha(incident);
        byte[] candidate = sha(fp);
        for (var old : db.rows("select * from repair where incident_key=? order by created_at desc",hash)) {
            if (Set.of("PENDING","VERIFIED","VALIDATING").contains(old.get("status").asText())) return get(key(old,"id"));
            if (old.get("status").asText().equals("REJECTED") && old.get("candidateHash").asText().equals(hex(candidate)))
                check(yes(body,"explicitRetry"), "CANDIDATE_REJECTED","该建议已被拒绝");
        }
        var id = id();
        db.write("""
            insert into repair(id,task_id,run_id,base_revision,position_key,incident_key,candidate_hash,
            fingerprint_json,diff_json,status,created_at) values(?,?,?,?,?,?,?,?,?,'PENDING',?)
            """, id,key(run,"taskId"),key(run,"runId"),run.get("revision").asInt(),position,
            hash,candidate,fp.toString(),diff.toString(),db.now());
        return get(id);
    }

    private static JsonNode sanitize(JsonNode input) {
        if (input.isObject()) {
            var out = obj();
            input.fields().forEachRemaining(e -> {
                if (!Set.of("timestamp","domId","token","ref","documentEpoch","elapsedMs","rowIndex","nodeId","anonId").contains(e.getKey()))
                    out.set(e.getKey(), sanitize(e.getValue()));
            });
            return out;
        }
        if (input.isArray()) {
            var out = array();
            input.forEach(i -> out.add(sanitize(i)));
            return out;
        }
        return input;
    }

    public ObjectNode get(String id) {
        return db.one("select * from repair where id=?",id).put("repairId",id);
    }
    public ArrayNode list(String taskId) {
        var rows = taskId == null ? db.rows("select * from repair order by created_at desc")
            : db.rows("select * from repair where task_id=? order by created_at desc",taskId);
        var result = array();
        for (var row : rows) result.add(row.put("repairId",key(row,"id")));
        return result;
    }
    private ObjectNode proposed(ObjectNode repair) {
        String taskId = key(repair,"taskId");
        int base = repair.get("baseRevision").asInt();
        revision(base, revisions.task(taskId).get("activeRev").asInt());
        var snapshot = revisions.snapshot(taskId,base);
        var original = original(snapshot,key(repair,"positionKey"));
        original.removeAll();
        original.setAll((ObjectNode)repair.get("fingerprint"));
        snapshot.put("pathDigest",hex(sha(Fingerprint.path(snapshot))));
        return snapshot;
    }

    public ObjectNode validate(String id, ObjectNode b) {
        var repair = get(id);
        check(yes(b,"confirmed"), "CONFIRMATION_REQUIRED","请确认临时验证授权及动作风险");
        var snapshot = proposed(repair);
        check(Set.of("PENDING","VERIFIED").contains(key(repair,"status")), "INVALID_STATE", "修复不可验证");
        var grant = planner.issue(snapshot,"validation",key(snapshot,"pathDigest"));
        var run = execution.start(b,snapshot,"validation",key(grant,"id"),id);
        db.write("update repair set status='VALIDATING',proof_run_id=null where id=?",id);
        return run;
    }

    public ObjectNode decide(String id,ObjectNode b) {
        var repair = get(id);
        check(yes(b,"confirmed"), "CONFIRMATION_REQUIRED","请明确确认修复决定");
        String decision = text(b,"decision",12);
        if (decision.equals("reject")) {
            check(db.write("update repair set status='REJECTED' where id=? and status in ('PENDING','VERIFIED')",id)==1,
                "INVALID_STATE","当前状态不可拒绝");
        } else {
            require(decision.equals("accept"), "决定无效");
            var snapshot = proposed(repair);
            check(repair.get("status").asText().equals("VERIFIED") && repair.hasNonNull("proofRunId"),
                "EVIDENCE_REQUIRED","应先从入口完整复验该候选");
            var run = execution.get(key(repair,"proofRunId"));
            check(id.equals(run.path("repairId").asText()) && run.get("status").asText().equals("SUCCEEDED")
                && hex(sha(original(run,key(repair,"positionKey")))).equals(repair.get("candidateHash").asText()),
                "EVIDENCE_REQUIRED","复验凭据不匹配");
            int rev = revisions.append(key(repair,"taskId"),repair.get("baseRevision").asInt(),snapshot,"REPAIR",null,null);
            db.write("update repair set status='ACCEPTED',published_rev=? where id=?",rev,id);
        }
        return get(id);
    }
}
