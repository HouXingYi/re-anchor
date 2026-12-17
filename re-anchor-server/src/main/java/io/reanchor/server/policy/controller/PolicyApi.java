package io.reanchor.server.policy.controller;

import static io.reanchor.server.common.json.Json.obj;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.persistence.Commands;
import io.reanchor.server.policy.service.CaptureBatch;
import io.reanchor.server.policy.service.Catalog;
import io.reanchor.server.policy.service.TargetAssets;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/**
 * 【Controller 接口层 / 访问策略、URL 规则与屏蔽目标】对外暴露核心策略编排与捕获资产的 REST API。
 *
 * <p>数据层级模型（四级树状结构，级联删除由 Flyway V5 外键 {@code ON DELETE CASCADE} 保障）：
 * <pre>
 * environment（工作区）
 *   └─ access_policy（访问策略）
 *        └─ url_rule（URL 正则匹配规则）
 *             └─ protected_target（屏蔽目标：含指纹与修订号）
 *                  └─ target_snapshot（冷数据大表：页面 HTML 快照与 Base64 截图）
 * </pre>
 *
 * <p>架构职责分工：
 * <ul>
 *   <li>所有<strong>写接口</strong>（POST / PATCH / DELETE）一律包在 {@link Commands#run} 中，
 *       自动获得账号级行锁、幂等去重、输入安检与原子事务回滚能力；</li>
 *   <li>{@link Catalog} 负责目录元数据 CRUD 与归属校验；</li>
 *   <li>{@link TargetAssets} 负责屏蔽目标及其快照资产的原子创建与带乐观锁的重新捕获；</li>
 *   <li>{@link CaptureBatch} 负责将前端本地验证通过的完整草稿（策略 + 规则 + 多个目标）在单事务内原子保存。</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/v1")
public class PolicyApi {
    private final Commands commands;
    private final Catalog catalog;
    private final TargetAssets assets;
    private final CaptureBatch captures;

    public PolicyApi(Commands commands, Catalog catalog, TargetAssets assets, CaptureBatch captures) {
        this.commands = commands;
        this.catalog = catalog;
        this.assets = assets;
        this.captures = captures;
    }

    /**
     * 原子保存一份完整的捕获草稿（可同时新建/复用策略、新建/修改/分裂 URL 规则，以及新增或重捕 1~32 个屏蔽目标）。
     * 整个草稿运行在同一个 {@code Commands.run} 事务中：要么全部落库，要么任一目标校验失败全部回滚。
     */
    @PostMapping("/captures")
    public ObjectNode capture(@RequestBody ObjectNode body) {
        return commands.run("capture.save", body, () -> captures.save(body));
    }

    /**
     * 获取指定工作区下的策略工作台总览（{@code policies} + {@code rules} + {@code targets}）。
     *
     * <p>使用 {@code @Transactional(readOnly = true)} 保证三张表的查询看到同一时间点的一致快照，
     * 且严格不关联 {@code target_snapshot} 大表（冷热分离），避免列表接口传输 MB 级截图数据。
     */
    @GetMapping("/studio")
    @Transactional(readOnly = true)
    public ObjectNode listing(@RequestParam String envId) {
        return catalog.listing(envId);
    }

    /** 在指定工作区下新建访问策略（默认 {@code enabled = false}，避免未配置完成就生效）。 */
    @PostMapping("/policies")
    public ObjectNode policy(@RequestBody ObjectNode body) {
        return commands.run("policy.create", body, () -> catalog.createPolicy(body));
    }

    /** 局部更新访问策略的名称或启停状态（白名单仅允许 {@code name}、{@code enabled}）。 */
    @PatchMapping("/policies/{id}")
    public ObjectNode editPolicy(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("policy.edit", body, () -> catalog.editPolicy(id, body));
    }

    /** 删除访问策略（数据库外键将自动级联清理其下属所有 URL 规则、屏蔽目标与快照）。 */
    @DeleteMapping("/policies/{id}")
    public ObjectNode removePolicy(@PathVariable String id) {
        return commands.run("policy.delete", obj(), () -> catalog.remove("access_policy", id));
    }

    /** 在指定策略下新建 URL 正则匹配规则。 */
    @PostMapping("/rules")
    public ObjectNode rule(@RequestBody ObjectNode body) {
        return commands.run("rule.create", body, () -> catalog.createRule(body));
    }

    /**
     * 局部更新 URL 规则的名称或正则表达式。
     * 若正则表达式发生实质变化，会自动递增该规则下所有屏蔽目标的 {@code revision}，防止旧草稿误覆盖。
     */
    @PatchMapping("/rules/{id}")
    public ObjectNode editRule(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("rule.edit", body, () -> catalog.editRule(id, body));
    }

    /** 删除 URL 规则（外键级联删除下属所有屏蔽目标与快照）。 */
    @DeleteMapping("/rules/{id}")
    public ObjectNode removeRule(@PathVariable String id) {
        return commands.run("rule.delete", obj(), () -> catalog.remove("url_rule", id));
    }

    /** 单独创建一个屏蔽目标及其对应的页面快照（同时校验指纹结构与快照标注一致性）。 */
    @PostMapping("/targets")
    public ObjectNode target(@RequestBody ObjectNode body) {
        return commands.run("target.create", body, () -> assets.create(body));
    }

    /** 获取单个屏蔽目标的完整详情（唯一会联查冷表 {@code target_snapshot} 返回 HTML 与截图的端点）。 */
    @GetMapping("/targets/{id}")
    public ObjectNode detail(@PathVariable String id) {
        return catalog.detail(id);
    }

    /**
     * 局部更新屏蔽目标的元数据（仅允许修改 {@code name}、{@code mask}、{@code enabled}）。
     * 注意：不允许单独修改 {@code fingerprint}，指纹变更必须连同新快照走 {@code /recapture} 端点。
     */
    @PatchMapping("/targets/{id}")
    public ObjectNode editTarget(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("target.edit", body, () -> catalog.editTarget(id, body));
    }

    /** 删除单个屏蔽目标（外键级联删除对应的 {@code target_snapshot}）。 */
    @DeleteMapping("/targets/{id}")
    public ObjectNode removeTarget(@PathVariable String id) {
        return commands.run("target.delete", obj(), () -> catalog.remove("protected_target", id));
    }

    /**
     * 重新捕获屏蔽目标：必须携带乐观锁修订号 {@code revision}，同时原子替换指纹、页面 URL 与快照并将 {@code revision + 1}。
     */
    @PostMapping("/targets/{id}/recapture")
    public ObjectNode recapture(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("target.recapture", body, () -> assets.replace(id, body));
    }
}
