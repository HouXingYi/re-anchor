package io.reanchor.server.policy;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.environment.Workspaces;
import io.reanchor.server.infra.Problem;
import io.reanchor.server.infra.Sessions;
import io.reanchor.server.infra.Store;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;
import org.springframework.stereotype.Service;

@Service
public class Catalog {
    private static final String TARGET_FIELDS =
            "t.id,t.rule_id,t.name,t.enabled,t.mask,t.url,t.fingerprint_json,t.revision";
    private final Store db;
    private final Sessions sessions;
    private final Workspaces workspaces;

    public Catalog(Store db, Sessions sessions, Workspaces workspaces) {
        this.sessions = sessions;
        this.db = db;
        this.workspaces = workspaces;
    }

    ObjectNode listing(String env) {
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

    void environment(String id) {
        workspaces.owned(id);
    }

    ObjectNode createPolicy(ObjectNode body) {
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

    ObjectNode policy(String id) {
        return db.one(
                """
                select p.* from access_policy p join environment e on p.env_id=e.id
                where p.id=? and e.owner_id=?
                """,
                id,
                sessions.owner());
    }

    ObjectNode editPolicy(String id, ObjectNode body) {
        var data = merge(policy(id), only(body, "name", "enabled"));
        db.write("update access_policy set name=?,enabled=? where id=?", text(data, "name", 160), enabled(data), id);
        return policy(id);
    }

    ObjectNode createRule(ObjectNode body) {
        var id = id();
        var parent = key(body, "policyId");
        policy(parent);
        db.write(
                "insert into url_rule(id,policy_id,name,pattern) values(?,?,?,?)",
                id,
                parent,
                text(body, "name", 160),
                pattern(body));
        return rule(id);
    }

    ObjectNode rule(String id) {
        return db.one(
                """
                select r.* from url_rule r join access_policy p on r.policy_id=p.id
                join environment e on p.env_id=e.id where r.id=? and e.owner_id=?
                """,
                id,
                sessions.owner());
    }

    ObjectNode editRule(String id, ObjectNode body) {
        return editRule(id, body, Set.of());
    }

    /** Recaptured targets have their revision advanced by the asset replacement in this same transaction. */
    ObjectNode editRule(String id, ObjectNode body, Set<String> recaptured) {
        var original = rule(id);
        var data = merge(original.deepCopy(), only(body, "name", "pattern"));
        String updated = pattern(data);
        db.write("update url_rule set name=?,pattern=? where id=?", text(data, "name", 160), updated, id);
        if (!updated.equals(original.path("pattern").asText())) {
            // Reject stale recapture drafts based on the original URL rule.
            for (var target : db.rows("select id from protected_target where rule_id=?", id)) {
                String targetId = key(target, "id");
                if (!recaptured.contains(targetId))
                    db.write("update protected_target set revision=revision+1 where id=?", targetId);
            }
        }
        return rule(id);
    }

    private static final String TARGET_OWNER =
            """
                join url_rule r on t.rule_id=r.id
                join access_policy p on r.policy_id=p.id join environment e on p.env_id=e.id
                where t.id=? and e.owner_id=?
                """;

    ObjectNode target(String id) {
        return db.one("select " + TARGET_FIELDS + " from protected_target t " + TARGET_OWNER, id, sessions.owner());
    }

    ObjectNode detail(String id) {
        return db.one(
                "select " + TARGET_FIELDS + ",s.snapshot_json from protected_target t"
                        + " join target_snapshot s on t.id=s.target_id "
                        + TARGET_OWNER,
                id,
                sessions.owner());
    }

    ObjectNode editTarget(String id, ObjectNode body) {
        var data = merge(target(id), only(body, "name", "mask", "enabled"));
        db.write(
                "update protected_target set name=?,enabled=?,mask=? where id=?",
                text(data, "name", 160),
                enabled(data),
                mask(data),
                id);
        return target(id);
    }

    ObjectNode remove(String table, String id) {
        switch (table) {
            case "access_policy" -> policy(id);
            case "url_rule" -> rule(id);
            case "protected_target" -> target(id);
            default -> throw Problem.missing();
        }
        if (db.write("delete from " + table + " where id=?", identifier(id)) != 1) throw Problem.missing();
        return obj().put("id", id);
    }

    private static String pattern(ObjectNode body) {
        var expression = text(body, "pattern", 4096);
        try {
            Pattern.compile(expression);
        } catch (PatternSyntaxException invalid) {
            throw new Problem(422, "INVALID_PATTERN", "URL 正则表达式格式不正确");
        }
        return expression;
    }

    static boolean enabled(ObjectNode data) {
        require(!data.has("enabled") || data.path("enabled").isBoolean(), "enabled 必须为布尔值");
        return data.path("enabled").asBoolean(true);
    }

    static String mask(ObjectNode data) {
        var value = text(data, "mask", 16);
        require(Set.of("transparent", "overlay", "blur").contains(value), "未知屏蔽方式");
        return value;
    }
}
