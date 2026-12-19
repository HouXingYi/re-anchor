package io.reanchor.server.policy.domain;

import static io.reanchor.server.common.exception.Problem.require;
import static io.reanchor.server.common.json.Json.number;
import static io.reanchor.server.common.json.Json.text;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * 【领域校验层 / Domain】DOM 元素定位指纹（{@code dom-v1}）的服务端结构校验器。
 *
 * <p>架构边界说明（为什么服务端只做“结构校验”而不做 CSS 解析或 DOM 匹配？）：
 * CSS 选择器语义解析与页面实时匹配证明（Live Proof）完全留在浏览器/Chromium 引擎侧执行；
 * 服务端作为数据守门人，只负责确保落库的指纹 JSON 满足协议版本、字段白名单（防脏字段注入）、
 * 复杂度上限（防 DoS 与爆炸嵌套）以及各定位模式之间的领域约束，绝不在服务端引入易受攻击的 HTML/CSS 解析器。
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：{@code TargetAssets.validateCapture}（新建与重捕屏蔽目标前强制校验）；</li>
 *   <li>下游依赖：无数据库与网络依赖，纯无状态领域规则校验（不通过统一抛 422 {@link Problem}）。</li>
 * </ul>
 */
public final class Fingerprint {
    /** 单份指纹允许的累计特征条件总数上限（跨 units.must + target.must/exclude/signals）。 */
    private static final int MAX_CONDITIONS = 100;

    /** 单个条件分组（如 must / exclude / signals / any / all）内允许的最大条目数。 */
    private static final int MAX_CONDITIONS_PER_GROUP = 32;

    /** 逻辑组合条件（any / all / not）的最大嵌套层数，防止深递归拖垮客户端匹配器或服务端校验。 */
    private static final int MAX_CONDITION_DEPTH = 5;

    /** 跨 iframe / Shadow DOM 穿透路径的最大根节点层数。 */
    private static final int MAX_SCOPE_ROOTS = 16;

    /** 目标元素候选 CSS 选择器的最大数量。 */
    private static final int MAX_SELECTORS = 12;

    /** 单个选择器、属性期望值等文本字段的统一长度上限。 */
    private static final int MAX_STRING_LENGTH = 2048;

    private Fingerprint() {}

    /**
     * 校验整份指纹 JSON 的协议版本、各子块结构、跨字段互斥约束以及总条件复杂度上限。
     *
     * <p>支持的定位能力概览：
     * <ul>
     *   <li>{@code scope} + 可选 {@code region}：限定生效的站点、路径前缀、iframe/ShadowRoot 穿透路径与唯一容器区域；</li>
     *   <li>{@code mode}（specific / position / many / condition）：支持精确元素、序号位置、批量多项与基于相邻文本/数值的条件匹配；</li>
     *   <li>{@code target.layoutGroup}：以锚点元素左右侧的 {@code rows x columns} 网格卡位定位卡片组；</li>
     *   <li>{@code target.popup}：由触发器弹出面板（通过 idref 或容器关联）内的单元素定位；</li>
     *   <li>{@code target.take}：在同一明确匹配范围内截取前 N 项；</li>
     *   <li>{@code units} + 可选 {@code identity}：列表行级作用域（逐行匹配或按 {@code unitKey} 锁定指定业务行）。</li>
     * </ul>
     */
    public static void validate(JsonNode fingerprint) {
        if (fingerprint.path("schemaVersion").isIntegralNumber()
                && fingerprint.path("schemaVersion").asInt() == 2
                && "css-v1".equals(fingerprint.path("enginePolicy").asText())) {
            validateCssV1(fingerprint);
            return;
        }
        // 1. 顶层白名单检查：拒绝任何未在契约中声明的未知字段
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
        // 2. 协议版本门禁：支持 schemaVersion=1/dom-v1 与 schemaVersion=2/css-v1
        if (!fingerprint.path("schemaVersion").isIntegralNumber()
                || fingerprint.path("schemaVersion").asInt() != 1
                || !"dom-v1".equals(fingerprint.path("enginePolicy").asText()))
            throw new Problem(422, "UNSUPPORTED_VERSION", "只支持指纹 v1(dom-v1) 或 v2(css-v1)");
        text(fingerprint, "intent", 4096);

        // 3. 逐块校验作用域、匹配模式与目标选择器基数
        validateScope(fingerprint);
        validateMode(fingerprint);
        var target = fingerprint.path("target");
        String cardinality = validateTarget(target);

        // 4. 校验特殊复合定位模式（网格卡片组 / 悬浮面板 / 取前 N 项）的互斥边界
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

        // 5. 校验验证策略、列表行作用域以及所有条件子树的总复杂度（<= 100）
        String coverage = validateVerification(fingerprint.path("verify"));
        int count = validateUnits(fingerprint, cardinality, coverage);
        for (String name : List.of("must", "exclude", "signals")) {
            for (var cond : list(target.path(name), MAX_CONDITIONS_PER_GROUP))
                count += feature(cond, 0, name.equals("signals"));
        }
        require(count <= MAX_CONDITIONS, "条件总数超过 100");
    }

    /** 校验 v2 版 CSS-First 屏蔽规则（{@code schemaVersion = 2, enginePolicy = "css-v1"}）。 */
    private static void validateCssV1(JsonNode rule) {
        shape(
                rule,
                "schemaVersion",
                "enginePolicy",
                "intent",
                "scope",
                "selector",
                "fallbackSelectors",
                "textFilter");
        text(rule, "intent", 4096);
        validateScope(rule);
        String selector = text(rule, "selector", MAX_STRING_LENGTH).trim();
        validateCssSelectorSafety(selector);
        if (rule.has("fallbackSelectors")) {
            for (var item : list(rule.path("fallbackSelectors"), MAX_SELECTORS)) {
                require(
                        item.isTextual()
                                && !item.asText().isBlank()
                                && item.asText().length() <= MAX_STRING_LENGTH,
                        "无效备用 CSS 选择器");
                validateCssSelectorSafety(item.asText().trim());
            }
        }
        if (rule.has("textFilter")) {
            var filter = rule.path("textFilter");
            shape(filter, "op", "value");
            require(
                    Set.of("contains", "equals", "notContains").contains(text(filter, "op", 16)),
                    "不支持的文本过滤条件");
            text(filter, "value", 256);
        }
    }

    /** 校验 CSS-First 选择器的基础安全底线：禁止整页范围（html/body/*）或非标准伪类（:contains/:has-text）。 */
    private static void validateCssSelectorSafety(String selector) {
        String lower = selector.toLowerCase();
        require(!lower.contains(":contains(") && !lower.contains(":has-text("), "仅支持标准浏览器 CSS 选择器");
        for (String part : lower.split(",")) {
            String trimmed = part.trim();
            require(
                    !trimmed.isEmpty()
                            && !Set.of("html", "body", "*", ":root", "html,body").contains(trimmed),
                    "CSS 选择器范围过宽，不能直接选中整页");
        }
    }

    /** 校验 {@code scope}（origin、以 {@code /} 开头的 pathPrefix、iframe/openShadow 穿透链）与可选 {@code region} 唯一容器。 */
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

    /** 校验 {@code target} 基础字段：至少 1 个（最多 12 个）非空 CSS 选择器以及合法匹配基数（one / many / onePerUnit）。 */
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

    /**
     * 校验 {@code target.layoutGroup} 网格卡位规则：
     * 必须在唯一 {@code region} 内以 {@code many} 模式匹配；网格维度限定在 {@code [2..6] x [2..6]}；
     * 可选指定整行 {@code row}、整列 {@code column}，或独立使用不重复的 {@code cells} 卡位列表（不可与 row/column 混用）。
     */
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
                // 将二维坐标 (row, column) 编码为一维索引，检测并拒绝重复卡位
                require(used.add((row - 1) * columns + column - 1), "指定卡位不能重复");
            }
        }
    }

    /**
     * 校验 {@code target.popup} 悬浮面板规则：
     * 只能在无标题的唯一面板 {@code region} 中匹配单个目标（{@code cardinality = one}），
     * 触发器与面板的关系分为 {@code idref}（aria-controls 等显式引用，禁止填 {@code containerCss}）和 {@code container}（必须填 {@code containerCss}）。
     */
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

    /** 校验 {@code verify} 就绪条件与空态处理策略，并返回 {@code coverage} 供 {@link #validateUnits} 交叉比对。 */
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

    /**
     * 校验 {@code units}（列表行作用域）与 {@code identity}（指定行身份）及 {@code verify.coverage} 的联动一致性，
     * 并返回 {@code units.must} 中的条件数量以计入总复杂度预算。
     */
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

    /** 严格字段白名单校验：确认 {@code node} 是 JSON 对象且所有键均在 {@code keys} 允许集合内。 */
    private static void shape(JsonNode node, String... keys) {
        require(node.isObject(), "缺少指纹字段");
        var allowed = Set.of(keys);
        node.fieldNames().forEachRemaining(k -> require(allowed.contains(k), "未知指纹字段"));
    }

    /** 校验 HTML/DOM 属性名格式（字母或下划线开头，仅允许常见属性字符）。 */
    private static void attribute(JsonNode n, String field) {
        require(text(n, field, 100).matches("[A-Za-z_][\\w:.-]*"), "属性名无效");
    }

    /** 校验 JSON 数组类型及其最大长度限制。 */
    private static JsonNode list(JsonNode n, int limit) {
        require(n.isArray() && n.size() <= limit, "无效条件列表");
        return n;
    }

    /**
     * 递归校验单条特征条件节点（以及 {@code any} / {@code all} / {@code not} 逻辑组合子树），
     * 返回本子树包含的条件节点总数。
     *
     * @param node     当前条件对象
     * @param depth    当前递归深度（严格限制 {@code < MAX_CONDITION_DEPTH}）
     * @param weighted 是否属于 {@code target.signals} 软信号组（软信号必须带 {@code (0, 1000]} 范围内的正权重）
     */
    private static int feature(JsonNode node, int depth, boolean weighted) {
        require(depth < MAX_CONDITION_DEPTH && node.isObject(), "条件过深或格式无效");
        // 深拷贝后再移除已校验的 weight 字段，便于后续按统一白名单调用 shape(...)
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

    /**
     * 校验顶层匹配模式 {@code mode} 及其附属参数：
     * <ul>
     *   <li>{@code position} 模式：必须提供正整数序号 {@code [1, 1000000]}；</li>
     *   <li>{@code condition} 模式：允许主比较条件 + 至多 3 条扁平 {@code and} 附加条件（禁止二级嵌套 {@code and}）。</li>
     * </ul>
     */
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

    /** 校验单条比较条件（文本匹配 {@code contains}/{@code equals} 或有限数值比较 {@code lt}/{@code gt}/{@code lte}/{@code gte}）。 */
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
