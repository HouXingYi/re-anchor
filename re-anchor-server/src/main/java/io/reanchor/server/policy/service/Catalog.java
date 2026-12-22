package io.reanchor.server.policy.service;

import static io.reanchor.server.common.exception.Problem.require;
import static io.reanchor.server.common.json.Json.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import io.reanchor.server.common.web.Sessions;
import io.reanchor.server.persistence.Store;
import io.reanchor.server.workspace.service.Workspaces;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;
import org.springframework.stereotype.Service;

/**
 * 【Service 业务层 / 策略目录服务】管理访问策略（{@code access_policy}）、URL 规则（{@code url_rule}）
 * 与屏蔽目标（{@code protected_target}）的目录查询、元数据维护、归属鉴权与删除。
 *
 * <p>核心数据库工程实践要点：
 * <ol>
 *   <li><strong>防越权（IDOR）JOIN 鉴权</strong>：任何按 ID 查询策略、规则、目标的 SQL 都向上 JOIN 至 {@code environment}，
 *       并附加条件 {@code e.owner_id = sessions.owner()}；若试图读取/修改/删除他人账号的 ID，查询为空并统一抛 404；</li>
 *   <li><strong>冷热数据分离</strong>：{@link #listing} 仅查询轻量级列（{@link #TARGET_FIELDS}），绝不关联大体积
 *       {@code target_snapshot}；只有 {@link #detail} 按需 JOIN 快照表；</li>
 *   <li><strong>级联版本推进</strong>：当 {@link #editRule} 更改了 URL 正则表达式时，自动把该规则下既有目标的
 *       {@code revision} 加 1，强制客户端基于旧规则打开的未提交重捕草稿在保存时触发 {@code 409 REVISION_CONFLICT}。</li>
 * </ol>
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：{@code PolicyApi}、{@link CaptureBatch}、{@link TargetAssets}；</li>
 *   <li>下游依赖：{@link Store}、{@link Sessions}、{@link Workspaces}。</li>
 * </ul>
 */
@Service
public class Catalog {
    /** 屏蔽目标的轻量级热数据字段清单（刻意排除 {@code appearance_json} 与冷表 {@code target_snapshot}）。 */
    private static final String TARGET_FIELDS =
            "t.id,t.rule_id,t.name,t.enabled,t.mask,t.url,t.fingerprint_json,t.revision";

    /** 目标归属权校验公共 JOIN 片段：确保目标必须沿 {@code rule -> policy -> environment} 归属当前登录用户。 */
    private static final String TARGET_OWNER =
            """
                join url_rule r on t.rule_id=r.id
                join access_policy p on r.policy_id=p.id join environment e on p.env_id=e.id
                where t.id=? and e.owner_id=?
                """;

    private final Store db;
    private final Sessions sessions;
    private final Workspaces workspaces;

    public Catalog(Store db, Sessions sessions, Workspaces workspaces) {
        this.sessions = sessions;
        this.db = db;
        this.workspaces = workspaces;
    }

    /**
     * 查询指定工作区下的全部策略、URL 规则与屏蔽目标摘要列表（按名称 + ID 稳定排序，不含快照截图）。
     */
    public ObjectNode listing(String env) {
        environment(env);
        var result = obj();
        result.set("policies", db.list("select * from access_policy where env_id=? order by name,id", env));
        result.set(
                "rules",
                db.list(
                        """
                select r.* from url_rule r join access_policy p on r.policy_id=p.id
                where p.env_id=? order by r.name,r.id
                """,
                        env));
        result.set(
                "targets",
                db.list(
                        "select " + TARGET_FIELDS
                                + """
                  from protected_target t join url_rule r on t.rule_id=r.id
                join access_policy p on r.policy_id=p.id where p.env_id=? order by t.name,t.id
                """,
                        env));
        return result;
    }

    /** 校验指定工作区存在且属于当前用户（不通过抛出 404）。 */
    public void environment(String id) {
        workspaces.owned(id);
    }

    /**
     * 新建访问策略：强制默认处于关闭态（{@code enabled = false}），
     * 即使请求体传入 {@code enabled: true} 也会被忽略，防止空策略提前激活。
     */
    public ObjectNode createPolicy(ObjectNode body) {
        var id = id();
        String env = key(body, "envId");
        environment(env);
        db.write(
                "insert into access_policy(id,env_id,name,enabled) values(?,?,?,false)",
                id,
                env,
                text(body, "name", 160));
        return policy(id);
    }

    /** 按 ID 查询当前用户拥有的访问策略；不存在或属于他人抛出 404。 */
    public ObjectNode policy(String id) {
        return db.one(
                """
                select p.* from access_policy p join environment e on p.env_id=e.id
                where p.id=? and e.owner_id=?
                """,
                id,
                sessions.owner());
    }

    /** 局部编辑访问策略（通过 {@code only(...)} 白名单仅允许修改 {@code name} 与 {@code enabled}）。 */
    public ObjectNode editPolicy(String id, ObjectNode body) {
        var data = merge(policy(id), only(body, "name", "enabled"));
        db.write("update access_policy set name=?,enabled=? where id=?", text(data, "name", 160), enabled(data), id);
        return policy(id);
    }

    /** 在指定策略下新建 URL 正则规则（先校验父策略归属权，再编译验证正则语法合法性）。 */
    public ObjectNode createRule(ObjectNode body) {
        var id = id();
        var parent = key(body, "policyId");
        policy(parent);
        db.write(
                "insert into url_rule(id,policy_id,name,pattern,block_page) values(?,?,?,?,?)",
                id,
                parent,
                text(body, "name", 160),
                pattern(body),
                blockPage(body));
        return rule(id);
    }

    /** 按 ID 查询当前用户拥有的 URL 规则；不存在或属于他人抛出 404。 */
    public ObjectNode rule(String id) {
        return db.one(
                """
                select r.* from url_rule r join access_policy p on r.policy_id=p.id
                join environment e on p.env_id=e.id where r.id=? and e.owner_id=?
                """,
                id,
                sessions.owner());
    }

    /** 编辑 URL 规则（独立编辑接口入口：无同事务重捕目标，若正则变化则该规则下全部目标版本均加 1）。 */
    public ObjectNode editRule(String id, ObjectNode body) {
        return editRule(id, body, Set.of());
    }

    /**
     * 编辑 URL 规则，并在正则发生变更时为未随本次事务重捕的目标递增乐观锁版本 {@code revision}。
     *
     * <p>为什么要排除 {@code recaptured} 集合？
     * 在 {@link CaptureBatch} 批量保存（{@code scope = "all"}）场景中，{@code recaptured} 里的目标
     * 会在同一事务的下一步 {@code TargetAssets.recapture} 里被校验旧 {@code revision} 并执行 {@code revision + 1}。
     * 若这里先替它们加了 1，下一步就会误触发 {@code 409 REVISION_CONFLICT} 且导致版本被多加一次！
     */
    public ObjectNode editRule(String id, ObjectNode body, Set<String> recaptured) {
        var original = rule(id);
        var data = merge(original.deepCopy(), only(body, "name", "pattern", "blockPage"));
        String updated = pattern(data);
        db.write(
                "update url_rule set name=?,pattern=?,block_page=? where id=?",
                text(data, "name", 160),
                updated,
                blockPage(data),
                id);
        if (!updated.equals(original.path("pattern").asText())) {
            // 规则 URL 正则已变化：推进其他未重捕目标的版本号，拒绝基于旧规则构建的过期草稿
            for (var target : db.rows("select id from protected_target where rule_id=?", id)) {
                String targetId = key(target, "id");
                if (!recaptured.contains(targetId))
                    db.write("update protected_target set revision=revision+1 where id=?", targetId);
            }
        }
        return rule(id);
    }

    /** 查询单个屏蔽目标的热数据摘要（不含 {@code target_snapshot} 大快照）。 */
    public ObjectNode target(String id) {
        return db.one("select " + TARGET_FIELDS + " from protected_target t " + TARGET_OWNER, id, sessions.owner());
    }

    /** 查询单个屏蔽目标的完整详情（JOIN 冷表 {@code target_snapshot} 一并返回 HTML 与截图数据）。 */
    public ObjectNode detail(String id) {
        return db.one(
                "select " + TARGET_FIELDS + ",s.snapshot_json from protected_target t"
                        + " join target_snapshot s on t.id=s.target_id "
                        + TARGET_OWNER,
                id,
                sessions.owner());
    }

    /** 局部编辑屏蔽目标的展示与行为元数据（仅允许 {@code name}、{@code mask}、{@code enabled}）。 */
    public ObjectNode editTarget(String id, ObjectNode body) {
        var data = merge(target(id), only(body, "name", "mask", "enabled"));
        db.write(
                "update protected_target set name=?,enabled=?,mask=? where id=?",
                text(data, "name", 160),
                enabled(data),
                mask(data),
                id);
        return target(id);
    }

    /**
     * 安全删除策略/规则/目标（三表复用同一方法）：
     * <ol>
     *   <li>通过 {@code switch} 白名单严格限定允许的表名，防止 SQL 表名拼接注入；</li>
     *   <li>在执行 {@code DELETE} 前先调用对应的归属权查询方法确认资源存在且属于当前用户；</li>
     *   <li>子资源的级联清理由数据库外键 {@code ON DELETE CASCADE} 原子完成。</li>
     * </ol>
     */
    public ObjectNode remove(String table, String id) {
        switch (table) {
            case "access_policy" -> policy(id);
            case "url_rule" -> rule(id);
            case "protected_target" -> target(id);
            default -> throw Problem.missing();
        }
        if (db.write("delete from " + table + " where id=?", identifier(id)) != 1) throw Problem.missing();
        return obj().put("id", id);
    }

    private static boolean blockPage(ObjectNode data) {
        require(!data.has("blockPage") || data.path("blockPage").isBoolean(), "blockPage 必须为布尔值");
        return yes(data, "blockPage");
    }

    /** 校验 URL 正则表达式的长度与语法合法性（编译失败返回 {@code 422 INVALID_PATTERN}）。 */
    private static String pattern(ObjectNode body) {
        var expression = text(body, "pattern", 4096);
        try {
            Pattern.compile(expression);
            if (blockPage(body)) com.google.re2j.Pattern.compile(expression);
        } catch (com.google.re2j.PatternSyntaxException invalid) {
            throw new Problem(422, "INVALID_PATTERN", "整页屏蔽需要 RE2 正则，不支持前后查找和反向引用");
        } catch (PatternSyntaxException invalid) {
            throw new Problem(422, "INVALID_PATTERN", "URL 正则表达式格式不正确");
        }
        return expression;
    }

    /** 提取并校验可选布尔字段 {@code enabled}（省略时默认为 {@code true}；若显式传值则必须是布尔类型）。 */
    public static boolean enabled(ObjectNode data) {
        require(!data.has("enabled") || data.path("enabled").isBoolean(), "enabled 必须为布尔值");
        return data.path("enabled").asBoolean(true);
    }

    /** 校验屏蔽遮罩方式枚举白名单（{@code transparent} 透明隐藏 / {@code overlay} 覆盖遮罩 / {@code blur} 模糊）。 */
    public static String mask(ObjectNode data) {
        var value = text(data, "mask", 16);
        require(Set.of("transparent", "overlay", "blur").contains(value), "未知屏蔽方式");
        return value;
    }
}
