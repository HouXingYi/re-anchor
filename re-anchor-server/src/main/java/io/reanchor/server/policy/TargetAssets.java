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

    private final LabSamples samples;

    public TargetAssets(Store db, Catalog catalog, LabSamples samples) {
        this.db = db;
        this.catalog = catalog;
        this.samples = samples;
    }

    ObjectNode create(ObjectNode data) {
        validateCapture(data);
        var rule = key(data, "ruleId");
        db.one("select id from url_rule where id=?", rule);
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
                Catalog.appearance(data).toString());
        db.write(
                "insert into target_snapshot(target_id,snapshot_json) values(?,?)",
                id,
                data.path("snapshot").toString());
        return catalog.target(id);
    }

    ObjectNode detail(String id) {
        var data = db.one(
                """
            select t.*,s.snapshot_json,s.report_json from protected_target t
            join target_snapshot s on t.id=s.target_id where t.id=?
            """,
                id);
        if (!data.hasNonNull("report")) data.remove("report");
        return data;
    }

    ObjectNode replace(String id, ObjectNode data, boolean healing) {
        var old = detail(id);
        Problem.revision(
                number(data, "revision", 1, Integer.MAX_VALUE),
                old.path("revision").asInt());
        validateCapture(data);
        String analysis = null;
        if (healing) {
            var report = data.path("report");
            require(report.isObject() && !report.isEmpty(), "确认自愈需附分析报告");
            require(report.path("question").asText("").isBlank(), "AI 仍需澄清目标，请补充信息后重新分析");
            number(report, "confidence", 0, 100);
            analysis = report.toString();
            // Preserve the actual old DB record, never a client-provided copy of the baseline.
            samples.archive(old, data, only(old, "fingerprint", "snapshot"), analysis);
        }
        db.write(
                "update target_snapshot set snapshot_json=?,report_json=? where target_id=?",
                data.path("snapshot").toString(),
                analysis,
                id);
        db.write(
                "update protected_target set fingerprint_json=?,appearance_json=?,url=? where id=?",
                data.path("fingerprint").toString(),
                Catalog.appearance(data).toString(),
                data.path("url").textValue(),
                id);
        catalog.resetObservations(id);
        return catalog.target(id);
    }

    ObjectNode sample(String id) {
        var current = detail(id);
        return samples.archive(current, current, null, null);
    }

    ObjectNode recapture(String id, ObjectNode data, String rule) {
        replace(id, data, false);
        db.write(
                "update protected_target set name=?,mask=?,rule_id=? where id=?",
                text(data, "name", 160),
                Catalog.mask(data),
                rule,
                id);
        return catalog.target(id);
    }

    private static void validateCapture(ObjectNode data) {
        Fingerprint.validate(data.path("fingerprint"));
        Snapshot.httpUrl(data);
        Snapshot.validate(data.path("snapshot"), true);
    }
}
