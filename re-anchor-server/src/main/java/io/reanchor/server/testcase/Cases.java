package io.reanchor.server.testcase;

import static io.reanchor.server.infra.Json.array;
import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.identifier;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.merge;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.only;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Problem.require;
import static io.reanchor.server.infra.Problem.revision;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import io.reanchor.server.revision.Fingerprint;
import java.util.Set;
import org.springframework.stereotype.Service;

@Service
public class Cases {
    private final Store db;
    private final Snapshots snapshots;

    public Cases(Store db, Snapshots snapshots) {
        this.db = db;
        this.snapshots = snapshots;
    }

    public ObjectNode create(String id, ObjectNode body) {
        ObjectNode content = obj();
        int version = 1;
        if (id != null) {
            var current = db.one("select * from test_case where id=? for update", id);
            int active = current.get("version").asInt();
            revision(body.path("expectedVersion").asInt(-1), active);
            version = active + 1;
            content = version(id, active, true);
            if (body.has("source")) require(current.get("source").equals(body.get("source")), "不可更换用例来源");
        } else id = id();
        merge(content, body);
        String name = text(content, "name", 160);
        String source = text(content, "source", 16);
        require(Set.of("snapshot", "fixture").contains(source), "未知来源");
        validateSet(content.path("expected"));
        byte[] digest = null;
        if (source.equals("snapshot")) {
            Fingerprint.validate(content.path("fingerprint"));
            digest = snapshots.save(content.path("snapshot"));
        } else {
            identifier(text(content, "fixture", 96));
            if (content.hasNonNull("fingerprint")) Fingerprint.validate(content.get("fingerprint"));
        }
        var data = only(
                content,
                "name",
                "source",
                "expected",
                "description",
                "fingerprint",
                "fixture",
                "capabilities",
                "expectedDecision",
                "actual",
                "steps",
                "tags");
        if (version == 1)
            db.write(
                    "insert into test_case(id,name,source,version,created_at) values(?,?,?,?,?)",
                    id,
                    name,
                    source,
                    version,
                    db.now());
        else db.write("update test_case set version=?,name=? where id=?", version, name, id);
        db.write(
                "insert into case_version(case_id,version,content_json,snapshot_digest) values(?,?,?,?)",
                id,
                version,
                data.toString(),
                digest);
        return version(id, version, false);
    }

    static void validateSet(JsonNode items) {
        require(items.isArray() && items.size() <= 4096, "需要对象标识列表");
        items.forEach(key -> require(key.isTextual() && key.asText().length() <= 256, "对象标识无效"));
    }

    public ArrayNode cases() {
        ArrayNode out = array();
        for (var current : db.rows("select id,version from test_case order by created_at desc"))
            out.add(version(key(current, "id"), current.get("version").asInt(), false));
        return out;
    }

    public ObjectNode details(String id) {
        var current = db.one("select version from test_case where id=?", id);
        var item = version(id, current.get("version").asInt(), true);
        ArrayNode versions = item.putArray("versions");
        for (var v : db.rows("select version from case_version where case_id=? order by version", id))
            versions.add(version(id, v.get("version").asInt(), true));
        return item;
    }

    ObjectNode version(String id, int version, boolean load) {
        var row = db.one(
                """
            select v.*,b.state as snapshot_state from case_version v left join snapshot_blob b on b.digest=v.snapshot_digest
            where v.case_id=? and v.version=?
            """,
                id,
                version);
        merge(row, row.remove("content")).put("id", id);
        if (load && row.hasNonNull("snapshotDigest")) {
            var node = snapshots.read(row.get("snapshotDigest").asText());
            if (node.isEmpty()) row.put("snapshotState", "MISSING");
            else row.set("snapshot", node.get());
        }
        return row;
    }
}
