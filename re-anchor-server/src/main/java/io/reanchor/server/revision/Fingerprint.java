package io.reanchor.server.revision;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.net.URI;
import java.util.*;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.*;

/** Structural counterpart to the browser compiler. CSS parsing and live proof stay in Chromium. */
public final class Fingerprint {
    private Fingerprint() {}

    public static void validate(JsonNode f) {
        shape(f, "schemaVersion", "enginePolicy", "intent", "scope", "target", "verify", "region", "identity", "units");
        if (!f.path("schemaVersion").isIntegralNumber() || f.path("schemaVersion").asInt() != 1 ||
                !"dom-v1".equals(f.path("enginePolicy").asText()))
            throw new io.reanchor.server.infra.Problem(422, "UNSUPPORTED_VERSION", "只支持指纹 v1 和 dom-v1");
        text(f, "intent", 4096);
        var scope = f.path("scope");
        shape(scope, "origin", "pathPrefix", "roots");
        text(scope, "origin", 2048);
        require(text(scope, "pathPrefix", 2048).startsWith("/"), "路径须以 / 开头");
        for (JsonNode root : list(scope.path("roots"), 16)) {
            String kind = text(root, "kind", 16);
            if (kind.equals("frame")) {
                shape(root, "kind", "origin", "host", "pathHint");
                text(root, "origin", 2048);
            } else {
                require(kind.equals("openShadow"), "不支持的根节点类型");
                shape(root, "kind", "host");
            }
            shape(root.path("host"), "css");
            text(root.path("host"), "css", 2048);
        }
        if (f.has("region")) {
            var region = f.get("region");
            shape(region, "cardinality", "css");
            text(region, "css", 2048);
            require("one".equals(region.path("cardinality").asText()), "限定区域应唯一");
        }
        var target = f.path("target");
        shape(target, "css", "signals", "must", "exclude", "cardinality");
        var selectors = list(target.path("css"), 12);
        require(!selectors.isEmpty(), "至少一个候选选择器");
        for (var css : selectors)
            require(css.isTextual() && !css.asText().isBlank() && css.asText().length() <= 2048, "CSS 无效");
        String cardinality = text(target, "cardinality", 16);
        require(Set.of("one", "many", "onePerUnit").contains(cardinality), "不支持的匹配基数");
        var verify = f.path("verify");
        shape(verify, "ready", "readyCss", "coverage", "empty", "emptyCss");
        require(Set.of("regionVisible","documentReady").contains(verify.path("ready").asText())
            && Set.of("requireEvidence","reject").contains(verify.path("empty").asText()), "验证配置不完整");
        if (verify.has("emptyCss")) text(verify, "emptyCss", 2048);
        if (verify.has("readyCss")) text(verify, "readyCss", 2048);
        String coverage = text(verify, "coverage", 24);
        int count = 0;
        if (f.has("units")) {
            JsonNode units = f.get("units");
            shape(units, "css", "unitKey", "must");
            text(units, "css", 2048);
            if (units.has("unitKey")) attribute(units, "unitKey");
            if (units.has("must")) for (var cond : list(units.get("must"), 32)) count += feature(cond, 0, false);
            if (f.has("identity")) {
                var identity = f.get("identity");
                shape(identity, "kind", "key", "expected");
                text(identity, "expected", 2048);
                require(cardinality.equals("one") && coverage.equals("specifiedUnit")
                    && "unitKeyEquals".equals(identity.path("kind").asText())
                    && text(identity, "key", 100).equals(units.path("unitKey").asText()), "对象身份与作用范围不一致");
            } else require(cardinality.equals("onePerUnit") && coverage.equals("eachUnit"), "整组须逐行验证");
        } else require(!cardinality.equals("onePerUnit") && !f.has("identity") && coverage.equals("target"), "缺少行作用范围");
        for (String name : List.of("must", "exclude", "signals")) {
            for (var cond : list(target.path(name), 32)) count += feature(cond, 0, name.equals("signals"));
        }
        require(count <= 100, "条件总数超过 100");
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
        require(depth < 5 && node.isObject(), "条件过深或格式无效");
        var f = (ObjectNode) node.deepCopy();
        if (weighted) {
            var w = f.path("weight");
            require(w.isNumber() && w.asDouble() > 0 && w.asDouble() <= 1000, "无效特征权重");
            f.remove("weight");
        }
        int size = 1;
        switch (text(f, "kind", 24)) {
            case "role", "name", "tag", "text" -> { shape(f, "kind", "equals"); text(f, "equals", 2048); }
            case "attribute" -> { shape(f, "kind", "equals", "name"); attribute(f, "name"); text(f, "equals", 2048); }
            case "ancestor", "self", "descendant", "adjacent" -> { shape(f, "kind", "css"); text(f, "css", 2048); }
            case "visible" -> { shape(f, "kind", "equals"); require(f.path("equals").isBoolean(), "可见性应为布尔值"); }
            case "any", "all" -> {
                shape(f, "kind", "conditions");
                require(!f.path("conditions").isEmpty(), "空条件组");
                for (var c : list(f.path("conditions"), 32)) size += feature(c, depth + 1, false);
            }
            case "not" -> { shape(f, "kind", "condition"); size += feature(f.path("condition"), depth + 1, false); }
            default -> require(false, "未知指纹操作符");
        }
        return size;
    }
    public static ObjectNode path(ObjectNode content) {
        var url = URI.create(text(content, "startUrl", 4096));
        require(url.getHost() != null && url.getUserInfo() == null &&
            ("http".equals(url.getScheme()) || "https".equals(url.getScheme())), "入口需为不含凭据的网页地址");
        JsonNode steps = list(content.path("steps"), 128);
        Set<String> ids = new HashSet<>();
        for (JsonNode step : steps) {
            if (step.hasNonNull("id")) require(ids.add(key(step, "id")), "步骤标识重复");
            String action = text(step, "action", 32);
            require(Set.of("click","hover","input","select","scroll","press","wait","fill","change","navigate","key").contains(action), "未知操作");
            require(!step.has("inputText"),"敏感参数必须使用本机引用");
            if (step.hasNonNull("value")) {
                String value = step.get("value").asText();
                require(step.get("value").isTextual() && ((action.equals("scroll") && value.matches("[0-9]{0,8}")) ||
                    (Set.of("fill","select","change","key").contains(action) && value.length() <= 120 &&
                    !value.matches("(?i).*(?:password|token|secret|cookie|验证码|密码|[0-9]{6,}|@|https?://).*"))),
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
        boolean valid = matched && hits > 0 && (!single || hits == 1)
            && (proof.hasNonNull("documentId") || proof.hasNonNull("documentEpoch"))
            && proof.path("missingUnits").isEmpty() && proof.path("conflicts").isEmpty()
            && !proof.path("sdkVersion").asText("").isBlank();
        var verification = proof.path("verification");
        if (fp.at("/target/cardinality").asText().equals("onePerUnit") && verification.hasNonNull("unitCount")) {
            Set<String> covered = new HashSet<>();
            verification.path("coveredUnits").forEach(v -> covered.add(v.asText()));
            valid &= verification.path("unitCount").asInt() == hits && verification.path("coveredUnits").size() == hits && covered.size() == hits;
        }
        check(valid, "EVIDENCE_REQUIRED", "需要当前页面已通过的预览结果");
    }
}
