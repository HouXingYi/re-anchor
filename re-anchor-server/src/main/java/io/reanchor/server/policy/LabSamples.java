package io.reanchor.server.policy;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import org.springframework.stereotype.Service;

/** Independent copies. Marking a failed capture must not publish a target or modify a previous healing report. */
@Service
public class LabSamples {
    private final Store db;
    private final Catalog catalog;

    public LabSamples(Store db, Catalog catalog) {
        this.db = db;
        this.catalog = catalog;
    }

    ObjectNode standalone(ObjectNode data) {
        String env = key(data, "envId");
        catalog.environment(env);
        require(data.path("snapshot").isObject(), "缺少用例快照");
        var snapshot = ((ObjectNode) data.path("snapshot")).deepCopy();
        if (!snapshot.has("expected")) snapshot.putArray("expected");
        Snapshot.validate(snapshot, false);
        var fingerprint = data.hasNonNull("fingerprint") ? data.path("fingerprint") : obj();
        if (!fingerprint.isObject() || !fingerprint.isEmpty()) Fingerprint.validate(fingerprint);
        require(!data.hasNonNull("report") || data.path("report").isObject(), "用例报告格式无效");
        return insert(
                env,
                data,
                fingerprint,
                snapshot,
                null,
                data.hasNonNull("report") ? data.get("report").toString() : null);
    }

    ObjectNode annotate(String id, ObjectNode data) {
        var sample = db.one("select id,name,source,snapshot_json from lab_sample where id=?", identifier(id));
        require("snapshot".equals(sample.path("source").asText()), "自愈样本保留修复时的原始标记");
        require(data.size() == 1 && data.has("expected"), "仅支持调整用例预期");
        var snapshot = (ObjectNode) sample.remove("snapshot");
        Snapshot.labels(snapshot.path("html").textValue(), data.path("expected"));
        snapshot.set("expected", data.get("expected"));
        db.write("update lab_sample set snapshot_json=? where id=?", snapshot.toString(), id);
        return sample;
    }

    ObjectNode archive(ObjectNode target, ObjectNode capture, ObjectNode before, String analysis) {
        var env = db.one(
                """
            select p.env_id from url_rule r join access_policy p on r.policy_id=p.id
            where r.id=?
            """,
                key(target, "ruleId"));
        return insert(
                key(env, "envId"), target, capture.path("fingerprint"), capture.path("snapshot"), before, analysis);
    }

    private ObjectNode insert(
            String env,
            ObjectNode target,
            JsonNode fingerprint,
            JsonNode snapshot,
            ObjectNode before,
            String analysis) {
        var id = id();
        var source = before == null ? "snapshot" : "healing";
        var name = text(target, "name", 160);
        db.write(
                """
            insert into lab_sample(id,env_id,name,source,mask,fingerprint_json,snapshot_json,before_json,report_json,created_at)
            values(?,?,?,?,?,?,?,?,?,?)
            """,
                id,
                env,
                name,
                source,
                Catalog.mask(target),
                fingerprint.toString(),
                snapshot.toString(),
                before == null ? null : before.toString(),
                analysis,
                db.now());
        return obj().put("id", id).put("name", name).put("source", source);
    }
}
