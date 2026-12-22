package io.reanchor.server.policy.service;

import static io.reanchor.server.common.exception.Problem.require;
import static io.reanchor.server.common.json.Json.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import io.reanchor.server.persistence.Store;
import io.reanchor.server.policy.domain.Fingerprint;
import io.reanchor.server.policy.domain.Snapshot;
import org.springframework.stereotype.Service;

/**
 * 【Service 业务层 / 屏蔽目标与快照资产】管理 {@code protected_target} 与 {@code target_snapshot} 的原子写入与版本控制。
 *
 * <p>核心不变量（Domain Invariant）：
 * <strong>不存在“只修改指纹而不提供匹配快照”的接口路径。</strong>
 * 每次新建或重新捕获目标，都必须同时提交经浏览器端验证通过的 {@code fingerprint} 与 {@code snapshot}，
 * 并在单次 {@code Commands.run} 事务内原子写入两张表，确保指纹与页面快照证据永远一一对应。
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：{@code PolicyApi}（单目标创建与重捕）、{@link CaptureBatch}（批量草稿保存）；</li>
 *   <li>下游依赖：{@link Store}、{@link Catalog}（父规则与目标归属查询）、{@link Fingerprint} 与 {@link Snapshot}（领域校验）。</li>
 * </ul>
 */
@Service
public class TargetAssets {
    private final Store db;
    private final Catalog catalog;

    public TargetAssets(Store db, Catalog catalog) {
        this.db = db;
        this.catalog = catalog;
    }

    /**
     * 原子创建屏蔽目标及其快照资产：
     * 先执行指纹结构 + 快照一致性校验，再校验父规则归属权，随后同事务写入 {@code protected_target} 与 {@code target_snapshot}。
     * 返回值仅包含热数据摘要（不含大体积快照）。
     */
    public ObjectNode create(ObjectNode data) {
        validateCapture(data);
        var rule = key(data, "ruleId");
        require(!yes(catalog.rule(rule), "blockPage"), "整页屏蔽规则不接受元素采集");
        var id = id();
        db.write(
                """
            insert into protected_target(id,rule_id,name,enabled,mask,url,fingerprint_json,appearance_json)
            values(?,?,?,?,?,?,?,?)
            """,
                id,
                rule,
                text(data, "name", 160),
                Catalog.enabled(data),
                Catalog.mask(data),
                data.path("url").textValue(),
                data.path("fingerprint").toString(),
                obj().put("kind", "none").toString());
        db.write(
                "insert into target_snapshot(target_id,snapshot_json) values(?,?)",
                id,
                data.path("snapshot").toString());
        return catalog.target(id);
    }

    /**
     * 带乐观锁校验的资产替换（对应 {@code POST /api/v1/targets/{id}/recapture}）：
     * <ol>
     *   <li>查询数据库当前记录并校验归属权（不存在或属于他人抛 404）；</li>
     *   <li><strong>乐观锁校验</strong>：比对客户端携带的 {@code revision} 与数据库当前 {@code revision}；
     *       若不等，说明在用户编辑期间该目标已被其他设备修改或父规则正则已变化，立刻抛 {@code 409 REVISION_CONFLICT} 附带最新 {@code currentRev}；</li>
     *   <li>校验新指纹与新快照合法性后，同步更新快照表与目标表，并将 {@code revision = revision + 1}。</li>
     * </ol>
     */
    public ObjectNode replace(String id, ObjectNode data) {
        var old = catalog.target(id);
        Problem.revision(
                number(data, "revision", 1, Integer.MAX_VALUE),
                old.path("revision").asInt());
        validateCapture(data);
        db.write(
                "update target_snapshot set snapshot_json=? where target_id=?",
                data.path("snapshot").toString(),
                id);
        db.write(
                "update protected_target set fingerprint_json=?,url=?,revision=revision+1 where id=?",
                data.path("fingerprint").toString(),
                data.path("url").textValue(),
                id);
        return catalog.target(id);
    }

    /**
     * 批量草稿场景下的完整重捕（由 {@link CaptureBatch#save} 调用）：
     * 在 {@link #replace} 完成乐观锁校验与指纹/快照替换之后，同步更新目标的名称、遮罩方式以及可能因规则分裂而变更的 {@code rule_id}。
     */
    public ObjectNode recapture(String id, ObjectNode data, String rule) {
        replace(id, data);
        db.write(
                "update protected_target set name=?,mask=?,rule_id=? where id=?",
                text(data, "name", 160),
                Catalog.mask(data),
                rule,
                id);
        return catalog.target(id);
    }

    /**
     * 综合校验单条捕获负载的完整性与跨字段一致性：
     * <ol>
     *   <li>{@link Fingerprint#validate}：校验指纹 Schema、操作符白名单、嵌套深度与互斥规则；</li>
     *   <li>{@link Snapshot#httpUrl} 与 {@link Snapshot#validate}：校验页面地址协议、HTML 标注及截图 Data URL；</li>
     *   <li><strong>交叉数量对齐校验</strong>：若指纹指定了 {@code take}（取前 N 项）或 {@code layoutGroup.cells}（指定网格卡位），
     *       则快照里 {@code expected} 命中的元素数量必须与声明数量精确一致，防止前端配置与真实高亮结果脱节。</li>
     * </ol>
     */
    private static void validateCapture(ObjectNode data) {
        var fingerprint = data.path("fingerprint");
        var snapshot = data.path("snapshot");
        Fingerprint.validate(fingerprint);
        Snapshot.httpUrl(data);
        Snapshot.validate(snapshot);
        var target = fingerprint.path("target");
        var cells = target.at("/layoutGroup/cells");
        int selected = snapshot.path("expected").size();
        if (target.has("take")) require(selected == target.path("take").intValue(), "快照命中数量与前若干项不符");
        if (cells.isArray()) require(selected == cells.size(), "快照命中数量与指定卡位不符");
    }
}
