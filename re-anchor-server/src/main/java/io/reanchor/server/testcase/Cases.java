package io.reanchor.server.testcase;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.*;
import io.reanchor.server.revision.Fingerprint;
import org.springframework.stereotype.Service;
import java.util.*;
import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.*;

@Service
public class Cases {
    private final Store db;
    private final Snapshots snapshots;

    public Cases(Store db, Snapshots snapshots) { this.db = db; this.snapshots = snapshots; }

    public ObjectNode create(String id, ObjectNode body) {
        ObjectNode content = obj();
        int version = 1;
        if (id != null) {
            var current = db.one("select * from test_case where id=? for update",id);
            int active = current.get("version").asInt();
            revision(body.path("expectedVersion").asInt(-1),active);
            version = active+1;
            content = version(id,active,true);
            if (body.has("source")) require(current.get("source").equals(body.get("source")), "不可更换用例来源");
        } else id = id();
        merge(content,body);
        String name = text(content,"name",160);
        String source = text(content,"source",16);
        require(Set.of("snapshot","fixture").contains(source), "未知来源");
        validateSet(content.path("expected"));
        byte[] digest = null;
        if (source.equals("snapshot")) {
            Fingerprint.validate(content.path("fingerprint"));
            digest = snapshots.save(content.path("snapshot"));
        } else {
            identifier(text(content,"fixture",96));
            if (content.hasNonNull("fingerprint")) Fingerprint.validate(content.get("fingerprint"));
        }
        var data = only(content,"name","source","expected","description","fingerprint","fixture",
            "capabilities","expectedDecision","actual","steps","tags");
        if (version == 1) db.write("insert into test_case(id,name,source,version,created_at) values(?,?,?,?,?)",id,name,source,version,db.now());
        else db.write("update test_case set version=?,name=? where id=?",version,name,id);
        db.write("insert into case_version(case_id,version,content_json,snapshot_digest) values(?,?,?,?)",
            id,version,data.toString(),digest);
        return version(id,version,false);
    }

    private static void validateSet(JsonNode items) {
        require(items.isArray() && items.size() <= 4096,"需要对象标识列表");
        items.forEach(key -> require(key.isTextual() && key.asText().length() <= 256, "对象标识无效"));
    }

    public ArrayNode cases() {
        ArrayNode out = array();
        for (var current : db.rows("select id,version from test_case order by created_at desc"))
            out.add(version(key(current,"id"),current.get("version").asInt(),false));
        return out;
    }

    public ObjectNode details(String id) {
        var current = db.one("select version from test_case where id=?",id);
        var item = version(id,current.get("version").asInt(),true);
        ArrayNode versions = item.putArray("versions");
        for (var v : db.rows("select version from case_version where case_id=? order by version",id))
            versions.add(version(id,v.get("version").asInt(),true));
        return item;
    }

    private ObjectNode version(String id,int version,boolean load) {
        var row = db.one("""
            select v.*,b.state as snapshot_state from case_version v left join snapshot_blob b on b.digest=v.snapshot_digest
            where v.case_id=? and v.version=?
            """, id,version);
        merge(row,row.remove("content")).put("id",id);
        if (load && row.hasNonNull("snapshotDigest")) {
            var node = snapshots.read(row.get("snapshotDigest").asText());
            if (node.isEmpty()) row.put("snapshotState","MISSING");
            else row.set("snapshot",node.get());
        }
        return row;
    }

    public ObjectNode start(ObjectNode body) {
        JsonNode ids = body.path("caseIds");
        require(ids.isArray() && !ids.isEmpty() && ids.size() <= 100,"每批需要 1 到 100 个用例");
        String id = id();
        ObjectNode inputs = only(body,"seed","sdkVersion","enginePolicy","environment","name");
        var frozen = inputs.putArray("cases");
        var seen = new HashSet<String>();
        for (var item : ids) {
            String caseId = identifier(item.asText());
            require(seen.add(caseId),"批次存在重复用例");
            int active = db.one("select version from test_case where id=?",caseId).get("version").asInt();
            int requested = body.path("versions").path(caseId).asInt(active);
            var row = version(caseId,requested,true);
            check(!"MISSING".equals(row.path("snapshotState").asText()), "SNAPSHOT_UNAVAILABLE","快照已失效");
            frozen.add(obj().put("caseId",caseId).put("version",requested));
        }
        db.write("insert into suite_run(id,status,inputs_json,started_at) values(?,'RUNNING',?,?)",id,inputs.toString(),db.now());
        return suite(id,false);
    }

    public ArrayNode history() {
        var out = array();
        for (var row : db.rows("select id from suite_run order by started_at desc limit 100")) out.add(suite(key(row,"id"),false));
        return out;
    }

    public ObjectNode suite(String id,boolean load) {
        var suite = db.one("select * from suite_run where id=?",id);
        merge(suite,suite.remove("inputs")).put("suiteId",id);
        suite.set("createdAt",suite.get("startedAt"));
        var rows = suite.remove("cases");
        var cases = suite.putArray("cases");
        for (var item : rows) cases.add(version(key(item,"caseId"),item.path("version").asInt(),load));
        var results = suite.putArray("results");
        for (var item : db.rows("select result_json from case_result where suite_id=?",id)) results.add(item.get("result"));
        return suite;
    }

    public ObjectNode report(String id, ObjectNode body) {
        var suite = suite(id,false);
        check(key(suite,"status").equals("RUNNING"),"INVALID_STATE","测试批次已结束");
        String caseId = key(body,"caseId");
        JsonNode input = null;
        for (var c : suite.path("cases")) if (caseId.equals(c.path("caseId").asText())) input = c;
        require(input != null,"用例未纳入批次");
        int version = input.get("version").asInt();
        if (body.has("version")) revision(body.get("version").asInt(),version);
        ObjectNode result = only(body,"actual","stage","decision","durationMs","reason","reasonCode","raw","sdkVersion");
        result.put("caseId",caseId).put("version",version);
        if (body.hasNonNull("actual")) {
            validateSet(body.get("actual"));
            List<JsonNode> missing = new ArrayList<>();
            input.path("expected").forEach(missing::add);
            var extra = result.putArray("extra");
            var correct = result.putArray("correct");
            for (var actual : body.get("actual")) {
                if (missing.remove(actual)) correct.add(actual);
                else extra.add(actual);
            }
            result.putArray("missing").addAll(missing);
            String expected = input.path("expectedDecision").asText("");
            String observed = body.path("decision").asText("");
            boolean decisionOk = expected.isBlank() ? Set.of("","matched","empty").contains(observed) : expected.equals(observed);
            boolean passed = decisionOk && missing.isEmpty() && extra.isEmpty();
            result.put("passed",passed).put("status",passed ? "PASSED" : "FAILED");
        } else result.put("status","NOT_APPLICABLE").put("passed",false).putNull("actual");
        db.write("insert into case_result(suite_id,case_id,version,result_json) values(?,?,?,?)",id,caseId,version,result.toString());
        if (suite.path("results").size()+1 == suite.path("cases").size())
            db.write("update suite_run set status='COMPLETED',ended_at=? where id=?",db.now(),id);
        return suite(id,false);
    }
}
