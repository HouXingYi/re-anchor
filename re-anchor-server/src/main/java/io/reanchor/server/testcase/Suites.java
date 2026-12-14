package io.reanchor.server.testcase;

import static io.reanchor.server.infra.Json.array;
import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.identifier;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.merge;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.only;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;
import static io.reanchor.server.infra.Problem.revision;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.springframework.stereotype.Service;

@Service
public class Suites {
    private static final int MAX_CASES_PER_SUITE = 100;
    private final Store db;
    private final Cases catalog;

    public Suites(Store db, Cases catalog) {
        this.db = db;
        this.catalog = catalog;
    }

    public ObjectNode start(ObjectNode body) {
        JsonNode ids = body.path("caseIds");
        require(ids.isArray() && !ids.isEmpty() && ids.size() <= MAX_CASES_PER_SUITE, "每批需要 1 到 100 个用例");
        String id = id();
        ObjectNode inputs = only(body, "seed", "sdkVersion", "enginePolicy", "environment", "name");
        var frozen = inputs.putArray("cases");
        var seen = new HashSet<String>();
        for (var item : ids) {
            String caseId = identifier(item.asText());
            require(seen.add(caseId), "批次存在重复用例");
            int active = db.one("select version from test_case where id=?", caseId)
                    .get("version")
                    .asInt();
            int requested = body.path("versions").path(caseId).asInt(active);
            var row = catalog.version(caseId, requested, true);
            check(!"MISSING".equals(row.path("snapshotState").asText()), "SNAPSHOT_UNAVAILABLE", "快照已失效");
            frozen.add(obj().put("caseId", caseId).put("version", requested));
        }
        db.write(
                "insert into suite_run(id,status,inputs_json,started_at) values(?,'RUNNING',?,?)",
                id,
                inputs.toString(),
                db.now());
        return suite(id, false);
    }

    public ArrayNode history() {
        var out = array();
        for (var row : db.rows("select id from suite_run order by started_at desc limit 100"))
            out.add(suite(key(row, "id"), false));
        return out;
    }

    public ObjectNode suite(String id, boolean load) {
        var suite = db.one("select * from suite_run where id=?", id);
        merge(suite, suite.remove("inputs")).put("suiteId", id);
        suite.set("createdAt", suite.get("startedAt"));
        var rows = suite.remove("cases");
        var cases = suite.putArray("cases");
        for (var item : rows)
            cases.add(catalog.version(key(item, "caseId"), item.path("version").asInt(), load));
        var results = suite.putArray("results");
        for (var item : db.rows("select result_json from case_result where suite_id=?", id))
            results.add(item.get("result"));
        return suite;
    }

    public ObjectNode report(String id, ObjectNode body) {
        var suite = suite(id, false);
        check(key(suite, "status").equals("RUNNING"), "INVALID_STATE", "测试批次已结束");
        String caseId = key(body, "caseId");
        JsonNode input = null;
        for (var c : suite.path("cases")) if (caseId.equals(c.path("caseId").asText())) input = c;
        require(input != null, "用例未纳入批次");
        int version = input.get("version").asInt();
        if (body.has("version")) revision(body.get("version").asInt(), version);
        ObjectNode result = compare(input, body);
        result.put("caseId", caseId).put("version", version);
        db.write(
                "insert into case_result(suite_id,case_id,version,result_json) values(?,?,?,?)",
                id,
                caseId,
                version,
                result.toString());
        if (suite.path("results").size() + 1 == suite.path("cases").size())
            db.write("update suite_run set status='COMPLETED',ended_at=? where id=?", db.now(), id);
        return suite(id, false);
    }

    /** Compare the observed set to the frozen answer. Null means the case did not run. */
    private static ObjectNode compare(JsonNode input, ObjectNode body) {
        ObjectNode result =
                only(body, "actual", "stage", "decision", "durationMs", "reason", "reasonCode", "raw", "sdkVersion");
        if (!body.hasNonNull("actual"))
            return result.put("status", "NOT_APPLICABLE").put("passed", false).putNull("actual");
        Cases.validateSet(body.get("actual"));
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
        boolean decisionOk =
                expected.isBlank() ? Set.of("", "matched", "empty").contains(observed) : expected.equals(observed);
        boolean passed = decisionOk && missing.isEmpty() && extra.isEmpty();
        result.put("passed", passed).put("status", passed ? "PASSED" : "FAILED");
        return result;
    }
}
