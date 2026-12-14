package io.reanchor.server.ai;

import static io.reanchor.server.infra.Json.bytes;
import static io.reanchor.server.infra.Json.hex;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.only;
import static io.reanchor.server.infra.Json.sha;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** Only evidence references cross this boundary. A model cannot add new executable selectors. */
final class AgentProtocol {
    private static final int CONTRACT_VERSION = 1;
    // Reserve space for identifiers and the envelope within the Agent's 64 KiB limit.
    private static final int CONTEXT_LIMIT_BYTES = 63_000;
    private static final Set<String> CONTEXT_FIELDS = Set.of(
            "role",
            "name",
            "intent",
            "scope",
            "count",
            "hasPeers",
            "features",
            "candidates",
            "steps",
            "reasonCode",
            "evidenceSetId",
            "feedback");
    private static final Pattern SENSITIVE_TEXT = Pattern.compile(
            "(?i)https?://|<[/!a-z]|(?:password|token|secret|cookie|authorization|api.key|密码|验证码)\\s*[:=：]|bearer +|sk-[a-z0-9_-]{12,}");

    private static final Map<String, Set<String>> RESPONSE_KINDS = Map.of(
            "suggestIntent", Set.of("intent", "clarify"),
            "assessPath", Set.of("riskReport"),
            "compileIntent", Set.of("candidates", "noProposal", "clarify", "requestContext", "previewCandidate"),
            "repair", Set.of("repairProposal", "noProposal", "clarify", "requestContext", "previewCandidate"));

    private AgentProtocol() {}

    static String operation(ObjectNode body) {
        String operation = text(body, "operation", 24);
        require(RESPONSE_KINDS.containsKey(operation), "未知分析类型");
        return operation;
    }

    static ObjectNode request(String id, int turn, String operation, JsonNode context) {
        require(context.isObject() && bytes(context.toString()).length < CONTEXT_LIMIT_BYTES, "上下文应为精简 JSON 对象");
        context.fieldNames().forEachRemaining(k -> require(CONTEXT_FIELDS.contains(k), "存在未许可的证据字段"));
        require(!SENSITIVE_TEXT.matcher(context.toString()).find(), "请先脱敏页面信息");
        for (var candidate : context.path("candidates"))
            require(candidate.equals(only(candidate, "ref", "name", "cardinality")), "候选仅允许匿名引用和范围");
        for (var step : context.path("steps")) require(step.equals(only(step, "action", "intent")), "动作仅允许类型与脱敏意图");
        var hash = sha(context);
        var request = obj().put("jobId", id)
                .put("turn", turn)
                .put("operation", operation)
                .put("contractVersion", CONTRACT_VERSION)
                .put("inputHash", hex(hash));
        request.set("context", context);
        return request;
    }

    static ObjectNode response(ObjectNode request, ObjectNode raw) {
        var supported = RESPONSE_KINDS.get(key(request, "operation"));
        require(supported.contains(text(raw, "kind", 32)), "分析类型不匹配");
        Set<JsonNode> requested = new HashSet<>();
        request.at("/context/candidates").forEach(requested::add);
        Set<String> accepted = new HashSet<>();
        for (var candidate : raw.path("candidates")) {
            var fields = only(candidate, "name", "ref", "cardinality");
            boolean known = requested.contains(fields) && accepted.add(key(fields, "ref"));
            boolean onlyAllowedFields =
                    only(candidate, "name", "ref", "cardinality", "explanation").equals(candidate);
            require(known && onlyAllowedFields, "候选不在当前引用中");
        }
        return only(
                raw,
                "kind",
                "intent",
                "suggestions",
                "candidates",
                "risks",
                "question",
                "mode",
                "toolCallId",
                "promptVersion",
                "model",
                "usage",
                "operation",
                "jobId",
                "turn",
                "inputHash",
                "contractVersion");
    }
}
