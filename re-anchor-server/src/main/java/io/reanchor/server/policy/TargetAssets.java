package io.reanchor.server.policy;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Problem;
import io.reanchor.server.infra.Store;
import org.springframework.stereotype.Service;

/** Operations called inside Commands.run. There is no path to update a fingerprint in isolation. */
@Service
public class TargetAssets {
    private final Store db;
    private final Catalog catalog;

    public TargetAssets(Store db, Catalog catalog) {
        this.db = db;
        this.catalog = catalog;
    }

    ObjectNode create(ObjectNode data) {
        validateCapture(data);
        var rule = key(data, "ruleId");
        catalog.rule(rule);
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

    ObjectNode replace(String id, ObjectNode data) {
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

    ObjectNode recapture(String id, ObjectNode data, String rule) {
        replace(id, data);
        db.write(
                "update protected_target set name=?,mask=?,rule_id=? where id=?",
                text(data, "name", 160),
                Catalog.mask(data),
                rule,
                id);
        return catalog.target(id);
    }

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
