package io.reanchor.server.policy.service;

import static io.reanchor.server.common.exception.Problem.check;
import static io.reanchor.server.common.exception.Problem.require;
import static io.reanchor.server.common.json.Json.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.persistence.Store;
import io.reanchor.server.policy.domain.Snapshot;
import java.util.HashSet;
import java.util.Set;
import org.springframework.stereotype.Service;

/**
 * 【Service 业务层 / 捕获草稿批量编排】在单次 {@code Commands.run} 事务内原子保存一份在浏览器端已验证通过的完整捕获草稿。
 *
 * <p>核心业务场景：
 * 用户在桌面端捕获页面元素时，可能一次性勾选多个屏蔽目标，并顺手新建策略、调整 URL 正则表达式，
 * 或对已有目标做“重新捕获 + 改遮罩方式”。本服务负责把策略、规则、目标三层联动编排在同一个数据库事务里，
 * 保证要么全部成功，要么全部回滚（不会出现“策略建好了但第 2 个目标校验失败导致留下空策略”的半成品状态）。
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：{@code PolicyApi.capture}（始终包裹在 {@code Commands.run} 的短事务 + 账号行锁内）；</li>
 *   <li>下游依赖：{@link Store}、{@link Catalog}（策略/规则校验与维护）、{@link TargetAssets}（目标及快照创建/重捕）。</li>
 * </ul>
 */
@Service
public class CaptureBatch {
    private final Store db;
    private final Catalog catalog;
    private final TargetAssets assets;

    public CaptureBatch(Store db, Catalog catalog, TargetAssets assets) {
        this.db = db;
        this.catalog = catalog;
        this.assets = assets;
    }

    /**
     * 执行完整草稿的校验、目标规则决策（复用/修改/分裂）与全部目标的批量落库。
     *
     * @param draft 前端提交的草稿对象，包含 {@code envId}、策略信息、规则信息、{@code scope} 与 1~32 个 {@code targets}
     * @return 落库后的 {@code {policy, rule, targets}} 汇总对象（不含大体积快照 Base64）
     */
    public ObjectNode save(ObjectNode draft) {
        if (draft.has("blockPage")) {
            require(draft.path("blockPage").isBoolean(), "blockPage 必须为布尔值");
            if (yes(draft, "blockPage")) return savePage(draft);
        }
        // 1. 校验草稿目标数量边界与 URL 修改作用范围（current=仅影响本次草稿目标，all=同步修改共享规则下全部目标）
        var items = draft.path("targets");
        require(items.isArray() && !items.isEmpty() && items.size() <= 32, "每次可保存 1 到 32 个屏蔽目标");
        var scope = draft.has("scope") ? text(draft, "scope", 16) : "current";
        require(Set.of("current", "all").contains(scope), "请选择网址修改范围");

        // 2. 校验工作区归属，并解析目标策略（复用已有 policyId 或按 policyName 新建策略），严格禁止跨工作区混用
        var policy = resolvePolicy(draft);

        // 3. 预检草稿里被编辑的既有目标集合，并决定所有目标最终落入哪条 URL 规则
        var original = draft.hasNonNull("ruleId") ? key(draft, "ruleId") : null;
        Set<String> replaced = editedTargets(items, original);
        var rule = destination(draft, key(policy, "id"), original, replaced, scope.equals("all"));

        // 4. 逐个落库：带 id 的目标走重捕（带乐观锁 revision 校验并迁至最终 ruleId），不带 id 的目标走新建
        var result = obj();
        result.set("policy", policy);
        result.set("rule", rule);
        var saved = result.putArray("targets");
        String ruleId = key(rule, "id");
        for (var item : items) {
            // deepCopy 避免修改入参 draft（draft 已被 Commands 用于计算请求哈希），并统一写入最终生效的 ruleId
            var data = ((ObjectNode) item).deepCopy().put("ruleId", ruleId);
            if (data.hasNonNull("id")) {
                saved.add(assets.recapture(key(data, "id"), data, ruleId));
            } else {
                saved.add(assets.create(data));
            }
        }
        return result;
    }

    private ObjectNode resolvePolicy(ObjectNode draft) {
        String env = key(draft, "envId");
        catalog.environment(env);
        var policy = draft.hasNonNull("policyId")
                ? catalog.policy(key(draft, "policyId"))
                : catalog.createPolicy(obj().put("envId", env).put("name", text(draft, "policyName", 160)));
        require(env.equals(key(policy, "envId")), "访问策略不属于当前环境");
        return policy;
    }

    /** 整页采集不改写元素规则。仅在同一事务中新建的策略可随本次确认启用。 */
    private ObjectNode savePage(ObjectNode draft) {
        require(!draft.has("targets") && !draft.has("ruleId"), "整页采集不能提交元素或改写原规则");
        Snapshot.httpUrl(draft);
        var policy = resolvePolicy(draft);
        var policyId = key(policy, "id");
        String pattern = text(draft, "pattern", 4096);
        String name = text(draft, "ruleName", 160);
        var rule = db.rows(
                        "select * from url_rule where policy_id=? and block_page=true and pattern=? order by id",
                        policyId,
                        pattern)
                .stream()
                .filter(row -> pattern.equals(text(row, "pattern", 4096)))
                .findFirst()
                .orElseGet(() -> catalog.createRule(newRule(policyId, name, pattern).put("blockPage", true)));
        require(com.google.re2j.Pattern.compile(pattern)
                        .matcher(text(draft, "url", 8192))
                        .find(),
                "规则未匹配当前网址");
        if (!draft.hasNonNull("policyId")) {
            policy = catalog.editPolicy(policyId, obj().put("enabled", true));
        }
        var result = obj();
        result.set("policy", policy);
        result.set("rule", rule);
        result.putArray("targets");
        return result;
    }

    /**
     * 提取并预检草稿中“待编辑的已有目标 ID”集合：
     * <ul>
     *   <li>新建目标（无 {@code id}）不允许携带 {@code revision}；</li>
     *   <li>同一草稿内禁止重复编辑同一个目标 ID；</li>
     *   <li>所有被编辑的既有目标必须归属当前用户，且原本就挂在本次草稿指定的原规则 {@code rule} 下（禁止借批量接口跨规则/跨工作区挪动目标）。</li>
     * </ul>
     */
    private Set<String> editedTargets(JsonNode items, String rule) {
        Set<String> replaced = new HashSet<>();
        for (var item : items) {
            require(item.isObject(), "屏蔽目标格式无效");
            if (!item.hasNonNull("id")) {
                require(!item.hasNonNull("revision"), "编辑目标需要提供原目标标识");
                continue;
            }
            String id = key(item, "id");
            require(replaced.add(id), "同一目标不能重复提交");
            require(key(catalog.target(id), "ruleId").equals(rule), "只能修改当前规则下的目标");
        }
        return replaced;
    }

    /**
     * 决策草稿的目标 URL 规则（支持新建、原地更新、以及共享规则安全分裂与精确复用）。
     *
     * <p>为什么会有“共享规则分裂（split）”设计？
     * 假设规则 R 下挂着目标 A 和目标 B。用户打开目标 A 调整了 URL 正则，且勾选了“仅对当前目标生效（{@code scope = current}）”。
     * 如果直接原地改规则 R 的 {@code pattern}，会无意中扩大或改变兄弟目标 B 的生效网页范围！
     * 因此本方法按以下分支决策：
     * <ol>
     *   <li>未指定原规则（{@code rule == null}）：直接新建规则；</li>
     *   <li>已指定原规则：先做 {@code expectedPattern} 乐观校验（防并发修改冲突返回 {@code 409 RULE_CHANGED}）；若正则未变化，直接复用原规则；</li>
     *   <li>正则发生变化时，检查原规则下是否存在“不在本次草稿 {@code replaced} 中”的兄弟目标（{@code shared}）：
     *       <ul>
     *         <li>若无兄弟目标（{@code !shared}）或用户明确选择 {@code scope = "all"}：原地修改原规则（并通过 {@code editRule(..., replaced)} 只给未重捕的兄弟目标递增一次 {@code revision}）；</li>
     *         <li>若存在兄弟目标且 {@code scope = "current"}：不动原规则，在同策略下查找正则<strong>大小写完全相等</strong>的既有规则复用，找不到则新建一条分裂规则。</li>
     *       </ul>
     *   </li>
     * </ol>
     */
    private ObjectNode destination(
            ObjectNode draft, String policy, String rule, Set<String> replaced, boolean applyAll) {
        String pattern = text(draft, "pattern", 4096);
        if (rule == null) return catalog.createRule(newRule(policy, text(draft, "ruleName", 160), pattern));

        var current = catalog.rule(rule);
        require(policy.equals(key(current, "policyId")), "网址规则不属于当前策略");
        require(!yes(current, "blockPage"), "整页屏蔽规则不接受元素采集，请选择其他网址规则");
        var oldPattern = text(current, "pattern", 4096);
        if (draft.hasNonNull("expectedPattern")) {
            check(oldPattern.equals(text(draft, "expectedPattern", 4096)), "RULE_CHANGED", "网址规则已被修改，请刷新并重新核对");
        }
        if (oldPattern.equals(pattern)) return current;

        // 'current' 作用域绝不改变草稿之外其他既有目标的生效范围
        var shared = db.rows("select id from protected_target where rule_id=?", rule).stream()
                .anyMatch(row -> !replaced.contains(key(row, "id")));
        if (!shared || applyAll) return catalog.editRule(rule, obj().put("pattern", pattern), replaced);

        // 注意：MySQL 默认的 VARCHAR 排序规则（如 utf8mb4_0900_ai_ci）可能不区分大小写，
        // 但 URL 正则表达式是严格区分大小写的，因此在 SQL 粗查后必须用 Java String.equals 做二次精确过滤！
        String name =
                draft.path("ruleName").asText("").isBlank() ? text(current, "name", 160) : text(draft, "ruleName", 160);
        return db
                .rows(
                        "select * from url_rule where policy_id=? and pattern=? and block_page=false order by id",
                        policy,
                        pattern)
                .stream()
                .filter(other -> pattern.equals(text(other, "pattern", 4096)))
                .findFirst()
                .orElseGet(() -> catalog.createRule(newRule(policy, name, pattern)));
    }

    private static ObjectNode newRule(String policy, String name, String pattern) {
        return obj().put("policyId", policy).put("name", name).put("pattern", pattern);
    }
}
