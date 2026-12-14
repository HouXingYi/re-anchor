package io.reanchor.server.healing;

import static io.reanchor.server.infra.Json.array;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.only;
import static io.reanchor.server.infra.Json.sha;
import static io.reanchor.server.infra.Json.yes;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Problem;
import io.reanchor.server.revision.Fingerprint;
import java.util.List;
import java.util.Set;

/** A proposal can change locator clues only. Everything else is part of the user's confirmed intent. */
final class RepairPolicy {
    private static final Set<String> NON_REPAIRABLE = Set.of(
            "AUTH_EXPIRED",
            "OBJECT_MISSING",
            "IDENTITY_UNPROVEN",
            "ROOT_UNAVAILABLE",
            "STEP_NOT_FOUND",
            "AMBIGUOUS",
            "COVERAGE_UNPROVEN",
            "BUDGET_EXCEEDED",
            "SCOPE_UNRESOLVED",
            "TIMEOUT",
            "NOT_READY",
            "INVALID_SELECTOR");
    private static final Set<String> VOLATILE_FIELDS =
            Set.of("timestamp", "domId", "token", "ref", "documentEpoch", "elapsedMs", "rowIndex", "nodeId", "anonId");

    private RepairPolicy() {}

    static void requireLocatorFailure(ObjectNode run) {
        String reason = run.path("reasonCode").asText("");
        String decision =
                run.at("/observation/decision").asText(run.path("decision").asText());
        boolean eligible = "FAILED".equals(run.path("status").asText())
                && !run.hasNonNull("repairId")
                && !NON_REPAIRABLE.contains(reason)
                && "mismatch".equals(decision)
                && !"local".equals(run.at("/observation/source").asText());
        check(eligible, "REPAIR_NOT_ALLOWED", "必须先证明对象存在并且是定位异常");
    }

    static ObjectNode original(ObjectNode snapshot, String position) {
        if (position.equals("target")) return (ObjectNode) snapshot.get("fingerprint");
        for (JsonNode step : snapshot.get("steps")) {
            if (position.equals(step.path("id").asText())) return (ObjectNode) step.get("locator");
        }
        throw new Problem(422, "INVALID_INPUT", "失败步骤不存在");
    }

    private static void preserveIntent(ObjectNode before, JsonNode proposed) {
        Fingerprint.validate(proposed);
        var baseline = before.deepCopy();
        var candidate = (ObjectNode) proposed.deepCopy();
        for (var fp : List.of(baseline, candidate)) {
            fp.withObject("/target").remove(List.of("css", "signals"));
        }
        check(baseline.equals(candidate), "INTENT_CHANGED", "修复只能替换定位线索，不能改动身份、意图、排除和范围");
        require(!before.equals(proposed), "候选没有变化");
    }

    static String validateProposal(ObjectNode run, ObjectNode body) {
        require(
                yes(body, "objectExists") && yes(body, "contextComplete") && yes(body, "localRecoveryFailed"),
                "缺少定位异常的证明");
        String position = key(body, "positionKey");
        boolean finalTarget = yes(run, "targetChecked");
        check(
                finalTarget
                        ? position.equals("target")
                        : position.equals(run.path("steps")
                                .path(run.path("stepNo").asInt() - 1)
                                .path("id")
                                .asText()),
                "INVALID_STATE",
                "只能修复本次失败的位置");
        var before = original(run, position);
        JsonNode fp = body.path("fingerprint");
        preserveIntent(before, fp);
        return position;
    }

    static byte[] incidentKey(ObjectNode run, ObjectNode body, String position, JsonNode diff) {
        var before = original(run, position);
        String reason = run.path("reasonCode").asText(body.path("reasonCode").asText("MISMATCH"));
        ObjectNode incident = only(run, "envId", "taskId", "revision");
        incident.put("position", position).put("reason", reason);
        incident.set("scope", before.get("scope"));
        incident.set("structuralDiff", sanitize(diff));
        return sha(incident);
    }

    private static JsonNode sanitize(JsonNode input) {
        if (input.isObject()) {
            var out = obj();
            for (var field : input.properties()) {
                if (!VOLATILE_FIELDS.contains(field.getKey())) out.set(field.getKey(), sanitize(field.getValue()));
            }
            return out;
        }
        if (input.isArray()) {
            var out = array();
            input.forEach(i -> out.add(sanitize(i)));
            return out;
        }
        return input;
    }
}
