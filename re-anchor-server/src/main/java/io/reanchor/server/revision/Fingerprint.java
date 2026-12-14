package io.reanchor.server.revision;

import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.only;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Problem;
import java.net.URI;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Structural counterpart to the browser compiler. CSS parsing and live proof stay in Chromium. */
public final class Fingerprint {
    private static final int MAX_CONDITIONS = 100;
    private static final int MAX_CONDITIONS_PER_GROUP = 32;
    private static final int MAX_CONDITION_DEPTH = 5;
    private static final int MAX_STEPS = 128;
    private static final int MAX_SCOPE_ROOTS = 16;
    private static final int MAX_SELECTORS = 12;
    private static final int MAX_STRING_LENGTH = 2048;
    private static final Set<String> STEP_ACTIONS =
            Set.of("click", "hover", "input", "select", "scroll", "press", "wait", "fill", "change", "navigate", "key");

    private Fingerprint() {}

    public static void validate(JsonNode fingerprint) {
        shape(
                fingerprint,
                "schemaVersion",
                "enginePolicy",
                "intent",
                "scope",
                "target",
                "verify",
                "region",
                "identity",
                "units");
        if (!fingerprint.path("schemaVersion").isIntegralNumber()
                || fingerprint.path("schemaVersion").asInt() != 1
                || !"dom-v1".equals(fingerprint.path("enginePolicy").asText()))
            throw new Problem(422, "UNSUPPORTED_VERSION", "只支持指纹 v1 和 dom-v1");
        text(fingerprint, "intent", 4096);
        validateScope(fingerprint);
        var target = fingerprint.path("target");
        String cardinality = validateTarget(target);
        String coverage = validateVerification(fingerprint.path("verify"));
        int count = validateUnits(fingerprint, cardinality, coverage);
        for (String name : List.of("must", "exclude", "signals")) {
            for (var cond : list(target.path(name), MAX_CONDITIONS_PER_GROUP))
                count += feature(cond, 0, name.equals("signals"));
        }
        require(count <= MAX_CONDITIONS, "条件总数超过 100");
    }

    private static void validateScope(JsonNode fingerprint) {
        var scope = fingerprint.path("scope");
        shape(scope, "origin", "pathPrefix", "roots");
        text(scope, "origin", MAX_STRING_LENGTH);
        require(text(scope, "pathPrefix", MAX_STRING_LENGTH).startsWith("/"), "路径须以 / 开头");
        for (JsonNode root : list(scope.path("roots"), MAX_SCOPE_ROOTS)) {
            String kind = text(root, "kind", 16);
            if (kind.equals("frame")) {
                shape(root, "kind", "origin", "host", "pathHint");
                text(root, "origin", MAX_STRING_LENGTH);
            } else {
                require(kind.equals("openShadow"), "不支持的根节点类型");
                shape(root, "kind", "host");
            }
            shape(root.path("host"), "css");
            text(root.path("host"), "css", MAX_STRING_LENGTH);
        }
        if (fingerprint.has("region")) {
            var region = fingerprint.get("region");
            shape(region, "cardinality", "css");
            text(region, "css", MAX_STRING_LENGTH);
            require("one".equals(region.path("cardinality").asText()), "限定区域应唯一");
        }
    }

    private static String validateTarget(JsonNode target) {
        shape(target, "css", "signals", "must", "exclude", "cardinality");
        var selectors = list(target.path("css"), MAX_SELECTORS);
        require(!selectors.isEmpty(), "至少一个候选选择器");
        for (var css : selectors)
            require(css.isTextual() && !css.asText().isBlank() && css.asText().length() <= MAX_STRING_LENGTH, "CSS 无效");
        String cardinality = text(target, "cardinality", 16);
        require(Set.of("one", "many", "onePerUnit").contains(cardinality), "不支持的匹配基数");
        return cardinality;
    }

    private static String validateVerification(JsonNode verify) {
        shape(verify, "ready", "readyCss", "coverage", "empty", "emptyCss");
        require(
                Set.of("regionVisible", "documentReady")
                                .contains(verify.path("ready").asText())
                        && Set.of("requireEvidence", "reject")
                                .contains(verify.path("empty").asText()),
                "验证配置不完整");
        if (verify.has("emptyCss")) text(verify, "emptyCss", MAX_STRING_LENGTH);
        if (verify.has("readyCss")) text(verify, "readyCss", MAX_STRING_LENGTH);
        return text(verify, "coverage", 24);
    }

    /** Return the number of unit conditions to include in the aggregate complexity limit. */
    private static int validateUnits(JsonNode fingerprint, String cardinality, String coverage) {
        int count = 0;
        if (fingerprint.has("units")) {
            JsonNode units = fingerprint.get("units");
            shape(units, "css", "unitKey", "must");
            text(units, "css", MAX_STRING_LENGTH);
            if (units.has("unitKey")) attribute(units, "unitKey");
            if (units.has("must"))
                for (var cond : list(units.get("must"), MAX_CONDITIONS_PER_GROUP)) count += feature(cond, 0, false);
            if (fingerprint.has("identity")) {
                var identity = fingerprint.get("identity");
                shape(identity, "kind", "key", "expected");
                text(identity, "expected", MAX_STRING_LENGTH);
                require(
                        cardinality.equals("one")
                                && coverage.equals("specifiedUnit")
                                && "unitKeyEquals".equals(identity.path("kind").asText())
                                && text(identity, "key", 100)
                                        .equals(units.path("unitKey").asText()),
                        "对象身份与作用范围不一致");
            } else require(cardinality.equals("onePerUnit") && coverage.equals("eachUnit"), "整组须逐行验证");
        } else
            require(
                    !cardinality.equals("onePerUnit") && !fingerprint.has("identity") && coverage.equals("target"),
                    "缺少行作用范围");
        return count;
    }

    private static void shape(JsonNode node, String... keys) {
        require(node.isObject(), "缺少指纹字段");
        var allowed = Set.of(keys);
        node.fieldNames().forEachRemaining(k -> require(allowed.contains(k), "未知指纹字段"));
    }

    private static void attribute(JsonNode n, String field) {
        require(text(n, field, 100).matches("[A-Za-z_][\\w:.-]*"), "属性名无效");
    }

    private static JsonNode list(JsonNode n, int limit) {
        require(n.isArray() && n.size() <= limit, "无效条件列表");
        return n;
    }

    private static int feature(JsonNode node, int depth, boolean weighted) {
        require(depth < MAX_CONDITION_DEPTH && node.isObject(), "条件过深或格式无效");
        var fingerprint = (ObjectNode) node.deepCopy();
        if (weighted) {
            var w = fingerprint.path("weight");
            require(w.isNumber() && w.asDouble() > 0 && w.asDouble() <= 1000, "无效特征权重");
            fingerprint.remove("weight");
        }
        int size = 1;
        switch (text(fingerprint, "kind", 24)) {
            case "role", "name", "tag", "text" -> {
                shape(fingerprint, "kind", "equals");
                text(fingerprint, "equals", MAX_STRING_LENGTH);
            }
            case "attribute" -> {
                shape(fingerprint, "kind", "equals", "name");
                attribute(fingerprint, "name");
                text(fingerprint, "equals", MAX_STRING_LENGTH);
            }
            case "ancestor", "self", "descendant", "adjacent" -> {
                shape(fingerprint, "kind", "css");
                text(fingerprint, "css", MAX_STRING_LENGTH);
            }
            case "visible" -> {
                shape(fingerprint, "kind", "equals");
                require(fingerprint.path("equals").isBoolean(), "可见性应为布尔值");
            }
            case "any", "all" -> {
                shape(fingerprint, "kind", "conditions");
                require(!fingerprint.path("conditions").isEmpty(), "空条件组");
                for (var c : list(fingerprint.path("conditions"), MAX_CONDITIONS_PER_GROUP))
                    size += feature(c, depth + 1, false);
            }
            case "not" -> {
                shape(fingerprint, "kind", "condition");
                size += feature(fingerprint.path("condition"), depth + 1, false);
            }
            default -> require(false, "未知指纹操作符");
        }
        return size;
    }

    public static ObjectNode path(ObjectNode content) {
        var url = URI.create(text(content, "startUrl", 4096));
        require(
                url.getHost() != null
                        && url.getUserInfo() == null
                        && ("http".equals(url.getScheme()) || "https".equals(url.getScheme())),
                "入口需为不含凭据的网页地址");
        JsonNode steps = list(content.path("steps"), MAX_STEPS);
        Set<String> ids = new HashSet<>();
        for (JsonNode step : steps) {
            if (step.hasNonNull("id")) require(ids.add(key(step, "id")), "步骤标识重复");
            String action = text(step, "action", 32);
            require(STEP_ACTIONS.contains(action), "未知操作");
            require(!step.has("inputText"), "敏感参数必须使用本机引用");
            if (step.hasNonNull("value")) {
                String value = step.get("value").asText();
                require(
                        step.get("value").isTextual()
                                && ((action.equals("scroll") && value.matches("[0-9]{0,8}"))
                                        || (Set.of("fill", "select", "change", "key")
                                                        .contains(action)
                                                && value.length() <= 120
                                                && !value.matches(
                                                        "(?i).*(?:password|token|secret|cookie|验证码|密码|[0-9]{6,}|@|https?://).*"))),
                        "敏感参数必须使用本机引用");
            }
            validate(step.path("locator"));
        }
        return only(content, "envId", "startUrl", "steps", "ready", "riskRevision", "parameters");
    }

    public static void evidence(JsonNode proof, JsonNode fp) {
        boolean matched = proof.path("decision").asText().equals("matched");
        int hits = proof.path("hitCount").asInt(proof.path("count").asInt(-1));
        boolean single = fp.at("/target/cardinality").asText().equals("one");
        boolean valid = matched
                && hits > 0
                && (!single || hits == 1)
                && (proof.hasNonNull("documentId") || proof.hasNonNull("documentEpoch"))
                && proof.path("missingUnits").isEmpty()
                && proof.path("conflicts").isEmpty()
                && !proof.path("sdkVersion").asText("").isBlank();
        var verification = proof.path("verification");
        if (fp.at("/target/cardinality").asText().equals("onePerUnit"))
            valid &= Coverage.consistent(verification, hits);
        check(valid, "EVIDENCE_REQUIRED", "需要当前页面已通过的预览结果");
    }
}
