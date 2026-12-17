package io.reanchor.server.workspace.service;

import static io.reanchor.server.common.json.Json.id;
import static io.reanchor.server.common.json.Json.identifier;
import static io.reanchor.server.common.json.Json.key;
import static io.reanchor.server.common.json.Json.obj;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import io.reanchor.server.common.web.Sessions;
import io.reanchor.server.persistence.Store;
import java.util.Optional;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 【Service 业务层 / 工作区（Environment）】管理账号工作区的懒初始化、主工作区固定（Pin）及归属权校验。
 *
 * <p>领域背景：数据库底层表名为历史沿用的 {@code environment}（每个工作区对应 Electron 的一个独立存储分区
 * {@code persist:ra-<id>}），V8 迁移为 {@code app_user} 增加了 {@code workspace_id} 字段，
 * 用于在多设备登录同一账号时固定指向同一个“主工作区”。
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：{@code WorkspaceApi}（前端拉取当前工作区）、{@code Catalog}（策略操作前校验 envId 归属）；</li>
 *   <li>下游依赖：{@link Store}（读写 {@code app_user}、{@code environment}）、{@link Sessions}（当前用户 ID）。</li>
 * </ul>
 */
@Service
public class Workspaces {
    private final Store db;
    private final Sessions sessions;

    public Workspaces(Store db, Sessions sessions) {
        this.db = db;
        this.sessions = sessions;
    }

    /**
     * 解析当前用户的有效工作区，并在必要时以并发安全的方式懒创建/固定主工作区。
     *
     * <p>为什么一个看起来像“读操作”的 {@code GET /api/v1/workspace} 必须加 {@code @Transactional} 和 {@code FOR UPDATE}？
     * 因为新注册用户（或刚升级到 V8 的老用户）首次进入应用时，可能同时打开多个窗口并发请求 {@code /workspace}。
     * 如果不先锁住当前账号行 {@code app_user(id = owner) FOR UPDATE}，两个并发请求都会发现 {@code workspace_id IS NULL}
     * 并各自插入一个“默认工作区”，造成同一账号出现重复默认工作区。加行锁后，并发请求会安全收敛到同一个主工作区。
     *
     * @param resumeEnvId 客户端可选传入的待恢复历史工作区 ID（若有效且归属本人则优先返回，但不覆盖主工作区记录）
     */
    @Transactional
    public ObjectNode resolve(String resumeEnvId) {
        String owner = sessions.owner();
        // 对当前账号行加排他锁，串行化该账号的首次主工作区选定/创建过程
        var account = db.one("select workspace_id from app_user where id=? for update", owner);
        var primary = find(account.path("workspaceId").textValue(), owner).orElseGet(() -> resolvePrimary(owner));
        // 若客户端请求恢复本账号名下的另一个历史活跃工作区则允许进入；他人 ID 或无效 ID 会静默回退到主工作区
        return find(resumeEnvId, owner).orElse(primary);
    }

    /** 校验指定工作区 ID 存在、处于 ACTIVE 状态且归属当前登录用户，否则抛出 404。 */
    public ObjectNode owned(String id) {
        return find(id, sessions.owner()).orElseThrow(Problem::missing);
    }

    /** 按 {@code (id, owner_id, state='ACTIVE')} 精准查询工作区（内置标识符格式校验）。 */
    private Optional<ObjectNode> find(String id, String owner) {
        if (id == null) return Optional.empty();
        return db.maybe(
                "select id,name from environment where id=? and owner_id=? and state='ACTIVE'", identifier(id), owner);
    }

    /**
     * 选定并持久化固定主工作区：
     * 面对旧版本遗留多个工作区的账号，优先挑选<strong>已经配置过 {@code access_policy}</strong>的工作区
     * （通过 {@code ORDER BY CASE WHEN EXISTS(...) THEN 0 ELSE 1 END, e.id} 保证结果确定性），
     * 若名下尚无任何活跃工作区则新建“默认工作区”，最后写回 {@code app_user.workspace_id} 供所有设备复用。
     */
    private ObjectNode resolvePrimary(String owner) {
        var primary = db.maybe(
                        """
                select e.id,e.name from environment e where e.owner_id=? and e.state='ACTIVE'
                order by case when exists (select 1 from access_policy p where p.env_id=e.id) then 0 else 1 end,e.id
                limit 1
                """,
                        owner)
                .orElseGet(() -> create(owner));
        db.write("update app_user set workspace_id=? where id=?", key(primary, "id"), owner);
        return primary;
    }

    /** 为当前用户新建一个状态为 ACTIVE 的默认工作区，并分配独立的浏览器持久分区键。 */
    private ObjectNode create(String owner) {
        String workspace = id();
        String name = "默认工作区";
        db.write(
                "insert into environment(id,owner_id,name,partition_key,state) values(?,?,?,?,'ACTIVE')",
                workspace,
                owner,
                name,
                "persist:ra-" + workspace);
        return obj().put("id", workspace).put("name", name);
    }
}
