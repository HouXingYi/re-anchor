package io.reanchor.server.policy;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import java.util.HashSet;
import java.util.Set;
import org.springframework.stereotype.Service;

/** Single Commands.run transaction for the complete, locally verified capture draft. */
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

    ObjectNode save(ObjectNode draft) {
        var items = draft.path("targets");
        require(items.isArray() && !items.isEmpty() && items.size() <= 32, "每次可保存 1 到 32 个屏蔽目标");
        var scope = draft.has("scope") ? text(draft, "scope", 16) : "current";
        require(Set.of("current", "all").contains(scope), "请选择网址修改范围");
        String env = key(draft, "envId");
        catalog.environment(env);
        var policy = draft.hasNonNull("policyId")
                ? catalog.policy(key(draft, "policyId"))
                : catalog.createPolicy(obj().put("envId", env).put("name", text(draft, "policyName", 160)));
        require(env.equals(key(policy, "envId")), "访问策略不属于当前环境");

        var original = draft.hasNonNull("ruleId") ? key(draft, "ruleId") : null;
        Set<String> replaced = editedTargets(items, original);
        var rule = destination(draft, key(policy, "id"), original, replaced, scope.equals("all"));
        var result = obj();
        result.set("policy", policy);
        result.set("rule", rule);
        var saved = result.putArray("targets");
        String ruleId = key(rule, "id");
        for (var item : items) {
            var data = ((ObjectNode) item).deepCopy().put("ruleId", ruleId);
            if (data.hasNonNull("id")) {
                saved.add(assets.recapture(key(data, "id"), data, ruleId));
            } else {
                saved.add(assets.create(data));
            }
        }
        return result;
    }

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

    private ObjectNode destination(
            ObjectNode draft, String policy, String rule, Set<String> replaced, boolean applyAll) {
        String pattern = text(draft, "pattern", 4096);
        if (rule == null) return catalog.createRule(newRule(policy, text(draft, "ruleName", 160), pattern));

        var current = catalog.rule(rule);
        require(policy.equals(key(current, "policyId")), "网址规则不属于当前策略");
        var oldPattern = text(current, "pattern", 4096);
        if (draft.hasNonNull("expectedPattern")) {
            check(oldPattern.equals(text(draft, "expectedPattern", 4096)), "RULE_CHANGED", "网址规则已被修改，请刷新并重新核对");
        }
        if (oldPattern.equals(pattern)) return current;

        // 'current' never widens the scope of existing targets outside this draft.
        var shared = db.rows("select id from protected_target where rule_id=?", rule).stream()
                .anyMatch(row -> !replaced.contains(key(row, "id")));
        if (!shared || applyAll) return catalog.editRule(rule, obj().put("pattern", pattern), replaced);

        // URL patterns are case-sensitive even if a MySQL collation isn't.
        String name =
                draft.path("ruleName").asText("").isBlank() ? text(current, "name", 160) : text(draft, "ruleName", 160);
        return db.rows("select * from url_rule where policy_id=? and pattern=? order by id", policy, pattern).stream()
                .filter(other -> pattern.equals(text(other, "pattern", 4096)))
                .findFirst()
                .orElseGet(() -> catalog.createRule(newRule(policy, name, pattern)));
    }

    private static ObjectNode newRule(String policy, String name, String pattern) {
        return obj().put("policyId", policy).put("name", name).put("pattern", pattern);
    }
}
