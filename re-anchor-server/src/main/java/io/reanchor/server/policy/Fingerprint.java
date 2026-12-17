package io.reanchor.server.policy;

import static io.reanchor.server.infra.Json.number;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Problem;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Structural counterpart to the browser compiler. CSS parsing and live proof stay in Chromium. */
public final class Fingerprint {
    private static final int MAX_CONDITIONS = 100;
    private static final int MAX_CONDITIONS_PER_GROUP = 32;
    private static final int MAX_CONDITION_DEPTH = 5;
    private static final int MAX_SCOPE_ROOTS = 16;
    private static final int MAX_SELECTORS = 12;
    private static final int MAX_STRING_LENGTH = 2048;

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
                "units",
                "mode",
                "position",
                "condition");
        if (!fingerprint.path("schemaVersion").isIntegralNumber()
                || fingerprint.path("schemaVersion").asInt() != 1
                || !"dom-v1".equals(fingerprint.path("enginePolicy").asText()))
            throw new Problem(422, "UNSUPPORTED_VERSION", "只支持指纹 v1 和 dom-v1");
        text(fingerprint, "intent", 4096);
        validateScope(fingerprint);
        validateMode(fingerprint);
        var target = fingerprint.path("target");
        String cardinality = validateTarget(target);
        if (target.has("layoutGroup")) validateLayoutGroup(fingerprint, cardinality);
        if (target.has("popup")) validatePopup(fingerprint, cardinality);
        if (target.has("take")) {
            number(target, "take", 1, 32);
            require(
                    Set.of("many", "onePerUnit").contains(cardinality)
                            && fingerprint.has("region")
                            && !fingerprint.has("identity")
                            && !fingerprint.has("position")
                            && !fingerprint.has("condition")
                            && !target.has("layoutGroup")
                            && !target.has("popup")
                            && (!fingerprint.has("mode")
                                    || "many".equals(fingerprint.path("mode").asText())),
                    "前若干项须来自同一明确的匹配范围");
        }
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
            shape(region, "cardinality", "css", "heading");
            text(region, "css", MAX_STRING_LENGTH);
            require("one".equals(region.path("cardinality").asText()), "限定区域应唯一");
            if (region.has("heading")) {
                var heading = region.get("heading");
                shape(heading, "css", "equals");
                text(heading, "css", MAX_STRING_LENGTH);
                text(heading, "equals", 80);
            }
        }
    }

    private static String validateTarget(JsonNode target) {
        shape(target, "css", "signals", "must", "exclude", "cardinality", "layoutGroup", "popup", "take");
        var selectors = list(target.path("css"), MAX_SELECTORS);
        require(!selectors.isEmpty(), "至少一个候选选择器");
        for (var css : selectors)
            require(css.isTextual() && !css.asText().isBlank() && css.asText().length() <= MAX_STRING_LENGTH, "CSS 无效");
        String cardinality = text(target, "cardinality", 16);
        require(Set.of("one", "many", "onePerUnit").contains(cardinality), "不支持的匹配基数");
        return cardinality;
    }

    private static void validateLayoutGroup(JsonNode fingerprint, String cardinality) {
        require(
                cardinality.equals("many")
                        && fingerprint.has("region")
                        && !fingerprint.has("units")
                        && (!fingerprint.has("mode")
                                || fingerprint.path("mode").asText().equals("many")),
                "组合区域应在同一限定区域内匹配多个元素");
        var group = fingerprint.at("/target/layoutGroup");
        shape(group, "anchorCss", "side", "rows", "columns", "row", "column", "cells");
        text(group, "anchorCss", MAX_STRING_LENGTH);
        require(Set.of("left", "right").contains(text(group, "side", 5)), "组合区域方向无效");
        int rows = number(group, "rows", 2, 6);
        int columns = number(group, "columns", 2, 6);
        if (group.has("row")) number(group, "row", 1, rows);
        if (group.has("column")) number(group, "column", 1, columns);
        if (group.has("cells")) {
            var cells = list(group.path("cells"), rows * columns);
            require(!cells.isEmpty() && !group.has("row") && !group.has("column"), "指定卡位须独立于整行或整列");
            var used = new HashSet<Integer>();
            for (var cell : cells) {
                shape(cell, "row", "column");
                int row = number(cell, "row", 1, rows);
                int column = number(cell, "column", 1, columns);
                require(used.add((row - 1) * columns + column - 1), "指定卡位不能重复");
            }
        }
    }

    private static void validatePopup(JsonNode fingerprint, String cardinality) {
        require(
                cardinality.equals("one")
                        && fingerprint.has("region")
                        && !fingerprint.path("region").has("heading")
                        && !fingerprint.has("units")
                        && !fingerprint.has("identity")
                        && !fingerprint.path("target").has("layoutGroup")
                        && (!fingerprint.has("mode")
                                || fingerprint.path("mode").asText().equals("specific")),
                "悬浮目标须在同一面板内匹配单个元素");
        var popup = fingerprint.at("/target/popup");
        shape(popup, "triggerCss", "relation", "containerCss");
        text(popup, "triggerCss", MAX_STRING_LENGTH);
        String relation = text(popup, "relation", 16);
        require(Set.of("idref", "container").contains(relation), "悬浮面板与触发器关联无效");
        if (relation.equals("container")) text(popup, "containerCss", MAX_STRING_LENGTH);
        else require(!popup.has("containerCss"), "显式关联不应有容器");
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
            case "ancestor", "self", "descendant", "layoutDescendant", "adjacent" -> {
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

    private static void validateMode(JsonNode fingerprint) {
        var mode = fingerprint.has("mode") ? text(fingerprint, "mode", 16) : "specific";
        require(Set.of("specific", "position", "many", "condition").contains(mode), "不支持的匹配方式");
        if (mode.equals("position") || fingerprint.has("position")) number(fingerprint, "position", 1, 1000000);
        if (!mode.equals("condition") && !fingerprint.has("condition")) return;
        var condition = fingerprint.path("condition");
        shape(condition, "css", "op", "value", "attribute", "and");
        comparison(condition);
        if (condition.has("and")) {
            for (var next : list(condition.get("and"), 3)) {
                shape(next, "css", "op", "value", "attribute");
                comparison(next);
            }
        }
    }

    private static void comparison(JsonNode condition) {
        text(condition, "css", MAX_STRING_LENGTH);
        var op = text(condition, "op", 16);
        require(Set.of("contains", "equals", "lt", "gt", "lte", "gte").contains(op), "不支持的比较条件");
        var value = text(condition, "value", 256);
        if (!Set.of("contains", "equals").contains(op)) {
            try {
                require(Double.isFinite(Double.parseDouble(value)), "数值条件无效");
            } catch (NumberFormatException invalid) {
                throw new Problem(422, "INVALID_INPUT", "数值条件无效");
            }
        }
        if (condition.has("attribute")) attribute(condition, "attribute");
    }
}
