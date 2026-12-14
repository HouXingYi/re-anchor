package io.reanchor.server;

import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.parse;
import static io.reanchor.server.infra.Json.yes;
import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.replay.BrowserControl;
import io.reanchor.server.scheduler.CalendarPlan;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class WorkflowsTest {
    private static AgentStub agent;

    @DynamicPropertySource
    static void isolateServices(DynamicPropertyRegistry registry) throws Exception {
        TestDatabase.configure(registry);
        agent = new AgentStub();
        registry.add("reanchor.agent-url", agent::url);
    }

    @AfterAll
    static void closeStub() {
        if (agent != null) agent.close();
    }

    @Autowired
    MockMvc mvc;

    @Autowired
    BrowserControl browserControl;

    private final String instance = id();
    private String env;

    private JsonNode send(String method, String path, JsonNode data, String token, int status) throws Exception {
        var req = MockMvcRequestBuilders.request(HttpMethod.valueOf(method), "/api/v1" + path)
                .header("X-ReAnchor-Client", "re-anchor-electron")
                .header("X-Request-Id", id())
                .header("Idempotency-Key", token)
                .contentType(MediaType.APPLICATION_JSON);
        if (data != null) req.content(data.toString());
        var response = mvc.perform(req).andReturn().getResponse();
        var json = response.getContentAsString(StandardCharsets.UTF_8);
        assertThat(response.getStatus())
                .describedAs(method + " " + path + " -> " + json)
                .isEqualTo(status);
        return parse(json);
    }

    private JsonNode post(String path, JsonNode data) throws Exception {
        return send("POST", path, data, id(), 200);
    }

    private JsonNode get(String path) throws Exception {
        return send("GET", path, null, id(), 200);
    }

    private ObjectNode client() {
        return obj().put("clientInstanceId", instance).put("workspaceEpoch", 2);
    }

    private void session() throws Exception {
        send("PUT", "/control/session", client().put("workspace", "replay"), id(), 200);
    }

    @BeforeEach
    void setup() throws Exception {
        env = key(post("/environments", obj().put("name", "单机测试")), "id");
    }

    private ObjectNode input(boolean withSteps) {
        var body = (ObjectNode)
                parse(
                        """
            {"name":"主包裹编辑","confirmed":true,"parentRevision":null,"steps":[],"startUrl":"https://qa.example/orders",
            "fingerprint":{"schemaVersion":1,"enginePolicy":"dom-v1","intent":"商品编辑","scope":{"origin":"https://qa.example","pathPrefix":"/","roots":[]},
            "target":{"css":[".edit"],"cardinality":"one","must":[],"exclude":[],"signals":[{"kind":"name","equals":"编辑","weight":4}]},
            "verify":{"ready":"documentReady","empty":"reject","coverage":"target"}},
            "evidence":{"decision":"matched","hitCount":1,"sdkVersion":"0.1.0","documentId":"doc-1"}}
            """);
        if (withSteps) {
            var step = obj().put("id", "open").put("action", "click").put("intent", "查看订单");
            step.set("locator", body.get("fingerprint").deepCopy());
            body.withArray("steps").add(step);
        }
        return body.put("envId", env);
    }

    private JsonNode publish(boolean steps) throws Exception {
        return post("/tasks/new/revisions", input(steps));
    }

    private ObjectNode consent(JsonNode task, String mode) {
        return obj().put("taskId", key(task, "id"))
                .put("pathDigest", task.get("pathDigest").asText())
                .put("mode", mode)
                .put("confirmed", true);
    }

    private ObjectNode claim(JsonNode task) throws Exception {
        var grant = post("/grants", consent(task, "once"));
        return client().put("taskId", key(task, "id"))
                .put("grantId", key(grant, "id"))
                .put("trigger", "manual");
    }

    @Test
    void historyKeepsRunIdentityAndOmitsDetailedEvidence() throws Exception {
        var task = publish(false);
        session();
        var run = post("/runs", claim(task));
        String path = "/runs/" + key(run, "id");
        post(
                path + "/transitions",
                client().put("status", "SUCCEEDED")
                        .put("targetChecked", true)
                        .put("hitCount", 1)
                        .put("decision", "matched"));

        var details = get(path);
        var history = get("/runs?taskId=" + key(task, "id"));
        assertThat(history).hasSize(1);
        var summary = history.get(0);
        for (String field :
                List.of("taskId", "runId", "revision", "status", "trigger", "finishedAt", "total", "decision")) {
            assertThat(summary.hasNonNull(field)).as(field).isTrue();
            assertThat(summary.get(field)).as(field).isEqualTo(details.get(field));
        }
        for (String field : List.of("stepEvents", "steps", "fingerprint", "result")) {
            assertThat(summary.has(field)).as(field).isFalse();
            assertThat(details.has(field)).as(field).isTrue();
        }
    }

    @Test
    void threeToFourAllowedButSameCountAndDuplicatedIdentityRejected() throws Exception {
        var body = input(false);
        var fp = body.withObject("/fingerprint");
        fp.putObject("units").put("css", "[data-row]").put("unitKey", "data-row");
        fp.withObject("/target").put("cardinality", "onePerUnit");
        fp.withObject("/verify").put("coverage", "eachUnit");
        var evidence = body.withObject("/evidence").put("hitCount", 3);
        var verification = evidence.putObject("verification").put("unitCount", 3);
        verification.putArray("coveredUnits").add("a").add("b").add("b");
        send("POST", "/tasks/new/revisions", body, id(), 409);
        verification.putArray("coveredUnits").add("a").add("b").add("c");
        var task = post("/tasks/new/revisions", body);
        session();
        var auth = consent(task, "once");
        auth.putArray("riskReview");
        var grant = post("/grants", auth);
        var run = post("/runs", client().put("taskId", key(task, "id")).put("grantId", key(grant, "id")));
        var outcome =
                client().put("status", "SUCCEEDED").put("targetChecked", true).put("hitCount", 4);
        var detail = outcome.putObject("observation").put("decision", "matched").put("source", "local");
        var proof = detail.putObject("verification").put("unitCount", 4);
        proof.putArray("coveredUnits").add("a").add("b").add("c").add("c");
        String path = "/runs/" + key(run, "id") + "/transitions";
        send("POST", path, outcome, id(), 409);
        proof.putArray("coveredUnits").add("a").add("b").add("c").add("d");
        var result = post(path, outcome);
        assertThat(result.get("hitCount").asInt()).isEqualTo(4);
        assertThat(result.get("riskReview").isArray()).isTrue();
        assertThat(get("/tasks/" + key(task, "id") + "/revisions")).hasSize(1);
    }

    @Test
    void revisionEvidenceRollbackAndDuplicate() throws Exception {
        var body = input(false);
        body.withObject("/evidence").put("decision", "mismatch");
        send("POST", "/tasks/new/revisions", body, id(), 409);
        assertThat(get("/tasks?envId=" + env)).isEmpty();
        var token = id();
        var task = send("POST", "/tasks/new/revisions", input(false), token, 200);
        assertThat(send("POST", "/tasks/new/revisions", input(false), token, 200)
                        .get("id"))
                .isEqualTo(task.get("id"));
        send("POST", "/tasks/new/revisions", input(false).put("name", "other"), token, 409);
        String path = "/tasks/" + key(task, "id");
        var grant = post("/grants", consent(task, "schedule"));
        var next = input(true).put("parentRevision", 1);
        post(path + "/revisions", next);
        assertThat(get(path).get("grants")).isEmpty();
        assertThat(send("POST", path + "/revisions", next, id(), 409)
                        .get("currentRev")
                        .asInt())
                .isEqualTo(2);
        var copy = post(
                path + "/rollback",
                obj().put("expectedRev", 2).put("revision", 1).put("confirmed", true));
        assertThat(copy.get("activeRev").asInt()).isEqualTo(3);
        assertThat(copy.get("steps")).isEmpty();
        assertThat(get(path + "/bundle")).isEqualTo(task.get("fingerprint"));
        assertThat(get(path + "/revisions")).hasSize(3);
        assertThat(grant.get("mode").asText()).isEqualTo("schedule");
    }

    @Test
    void pauseDispatchAndReview() throws Exception {
        session();
        var task = publish(true);
        var auth = claim(task);
        String token = id();
        var run = send("POST", "/runs", auth, token, 200);
        String path = "/runs/" + key(run, "id");
        assertThat(send("POST", "/runs", auth, token, 200).get("runId")).isEqualTo(run.get("id"));
        send("POST", "/runs", auth, id(), 409);
        post(path + "/transitions", client().put("status", "PAUSED"));
        send("PUT", "/control/session", client().put("workspace", "browse").put("workspaceEpoch", 3), id(), 409);
        post(path + "/transitions", client().put("status", "RUNNING"));
        String step = path + "/steps/1/events";
        var b = client().put("event", "DISPATCH_INTENT");
        var ticket = id();
        assertThat(yes(send("POST", step, b, ticket, 200), "dispatchAllowed")).isTrue();
        assertThat(yes(send("POST", step, b, ticket, 200), "dispatchAllowed")).isFalse();
        send("POST", step, b, id(), 409);
        post(step, client().put("event", "SENT"));
        var lost = post(path + "/transitions", client().put("status", "CANCELLED"));
        assertThat(lost.get("status").asText()).isEqualTo("OUTCOME_UNKNOWN");
        assertThat(lost.get("hitCount").isNull()).isTrue();
        post(path + "/transitions", client().put("status", "REVIEWED").put("confirmed", true));
        send("POST", "/runs", auth, id(), 409);
    }

    @Test
    void structuredDraftAndInvalidation() throws Exception {
        var draft = post("/drafts", input(false));
        var evidence = input(false).withObject("/evidence");
        evidence.put("draftRevision", 1).put("candidateHash", key(draft, "candidateHash"));
        var proof = post("/drafts/" + key(draft, "id") + "/evidence", evidence);
        send("PUT", "/drafts/" + key(draft, "id"), obj().put("draftRevision", 1).put("name", "更新后的意图"), id(), 200);
        var publish = obj().put("draftId", key(draft, "id"))
                .put("evidenceId", key(proof, "id"))
                .put("confirmed", true);
        send("POST", "/tasks/" + key(draft, "taskId") + "/revisions", publish, id(), 409);
        var bad = input(false);
        bad.withObject("/fingerprint/target").putArray("must").addObject().put("kind", "unknown");
        send("POST", "/tasks/new/revisions", bad, id(), 422);
        assertThat(get("/tasks?envId=" + env)).isEmpty();
    }

    @Test
    void repairRequiresEvidenceAndUserDecision() throws Exception {
        session();
        var task = publish(false);
        String taskId = key(task, "id");
        var run = post("/runs", claim(task));
        ObjectNode failure = client().put("status", "FAILED")
                .put("targetChecked", true)
                .put("hitCount", 0)
                .put("reasonCode", "TARGET_MISMATCH");
        failure.putObject("observation").put("decision", "mismatch").put("source", "none");
        var finalRun = post("/runs/" + key(run, "id") + "/transitions", failure);
        assertThat(finalRun.get("hitCount").asInt()).isZero();
        ObjectNode proposal = obj().put("runId", key(run, "id"))
                .put("contextComplete", true)
                .put("localRecoveryFailed", true)
                .put("objectExists", true)
                .put("positionKey", "target");
        proposal.set("fingerprint", task.get("fingerprint").deepCopy());
        proposal.withObject("/fingerprint/target").putArray("css").add(".new-button");
        var invalid = proposal.deepCopy();
        invalid.withObject("/fingerprint").put("intent", "另一个目标");
        send("POST", "/repairs", invalid, id(), 409);
        var repair = post("/repairs", proposal);
        assertThat(post("/repairs", proposal).get("id")).isEqualTo(repair.get("id"));
        String path = "/repairs/" + key(repair, "id");
        var decision = obj().put("decision", "accept").put("confirmed", true);
        send("POST", path + "/decisions", decision, id(), 409);
        send("POST", path + "/validations", client(), id(), 409);
        var validation = post(path + "/validations", client().put("confirmed", true));
        assertThat(validation.get("fingerprint")).isEqualTo(proposal.get("fingerprint"));
        var success = client().put("status", "SUCCEEDED")
                .put("targetChecked", true)
                .put("hitCount", 1)
                .put("decision", "matched");
        post("/runs/" + key(validation, "id") + "/transitions", success);
        assertThat(get("/tasks/" + taskId).get("activeRev").asInt()).isEqualTo(1);
        post(path + "/decisions", decision);
        assertThat(get("/tasks/" + taskId).get("activeRev").asInt()).isEqualTo(2);
        assertThat(get("/tasks/" + taskId + "/bundle")).isEqualTo(proposal.get("fingerprint"));
    }

    @Test
    void snapshotHistoryIsFrozenAndSameCountMismatchFails() throws Exception {
        var sample = (ObjectNode)
                parse(
                        """
            {"name":"分组示例","source":"snapshot","expected":["a","b","c"],
             "snapshot":{"tag":"div","attrs":{"class":"row"},"children":[]}}
            """);
        sample.set("fingerprint", input(false).get("fingerprint"));
        var unsafe = sample.deepCopy();
        unsafe.withObject("/snapshot/attrs").put("onclick", "example");
        send("POST", "/cases", unsafe, id(), 422);
        var created = post("/cases", sample);
        var id = key(created, "id");
        var batch = obj();
        batch.putArray("caseIds").add(id);
        var suite = post("/suites", batch);
        var version = obj().put("expectedVersion", 1);
        version.putArray("expected").add("a").add("b").add("other");
        post("/cases/" + id + "/versions", version);
        assertThat(get("/cases/" + id).path("versions")).hasSize(2);
        var report = obj().put("caseId", id).put("passed", true);
        report.putArray("actual").add("a").add("b").add("other");
        String path = "/suites/" + key(suite, "id");
        post(path + "/results", report);
        var frozen = get(path);
        assertThat(frozen.at("/cases/0/snapshot")).isEqualTo(sample.get("snapshot"));
        assertThat(frozen.at("/cases/0/version").asInt()).isEqualTo(1);
        assertThat(frozen.at("/results/0/passed").asBoolean()).isFalse();
        assertThat(frozen.at("/results/0/missing/0").asText()).isEqualTo("c");
        assertThat(frozen.at("/results/0/extra/0").asText()).isEqualTo("other");
        assertThat(frozen.get("status").asText()).isEqualTo("COMPLETED");
    }

    @Test
    void missingBusinessObjectDoesNotTriggerHealing() throws Exception {
        session();
        var task = publish(true);
        var run = post("/runs", claim(task));
        var failure = client().put("status", "FAILED")
                .put("reasonCode", "STEP_NOT_FOUND")
                .put("stepNo", 1);
        failure.putObject("observation").put("decision", "mismatch");
        var result = post("/runs/" + key(run, "id") + "/transitions", failure);
        assertThat(result.get("hitCount").isNull()).isTrue();
        assertThat(result.get("targetChecked").asBoolean()).isFalse();
        send("POST", "/repairs", obj().put("runId", key(run, "id")), id(), 409);
        var ai = obj().put("operation", "repair").put("runId", key(run, "id"));
        ai.putObject("context").put("reasonCode", "STEP_NOT_FOUND");
        send("POST", "/ai-jobs", ai, id(), 409);
    }

    private JsonNode awaitJob(String id) throws Exception {
        for (int i = 0; i < 75; i++) {
            var job = get("/ai-jobs/" + id);
            if (!Set.of("RUNNING", "QUEUED").contains(job.get("status").asText())) return job;
            Thread.sleep(50);
        }
        throw new AssertionError("Agent timeout");
    }

    @Test
    void restartedClientMayReviewButCannotRedispatch() throws Exception {
        session();
        var task = publish(true);
        var auth = claim(task);
        var run = post("/runs", auth);
        String path = "/runs/" + key(run, "id");
        post(path + "/steps/1/events", client().put("event", "DISPATCH_INTENT"));
        browserControl.restart();
        assertThat(get("/control/recovery").at("/activeRun/status").asText()).isEqualTo("OUTCOME_UNKNOWN");
        var newClient =
                obj().put("clientInstanceId", id()).put("workspaceEpoch", 1).put("workspace", "browse");
        send("PUT", "/control/session", newClient, id(), 200);
        newClient.put("workspace", "replay").put("workspaceEpoch", 2);
        send("PUT", "/control/session", newClient, id(), 200);
        var other = claim(task);
        other.set("clientInstanceId", newClient.get("clientInstanceId"));
        send("POST", "/runs", other, id(), 409);
        send("POST", path + "/steps/1/events", newClient.deepCopy().put("event", "DISPATCH_INTENT"), id(), 409);
        var review = newClient.deepCopy().put("status", "REVIEWED");
        send("POST", path + "/transitions", review, id(), 409);
        post(path + "/transitions", review.put("confirmed", true));
        var recovery = get("/control/recovery");
        assertThat(recovery.hasNonNull("activeRun")).isFalse();
        assertThat(get(path).get("status").asText()).isEqualTo("REVIEWED");
        assertThat(get(path).get("stepEvents")).hasSize(1);
        auth.set("clientInstanceId", newClient.get("clientInstanceId"));
        send("POST", "/runs", auth, id(), 409);
    }

    @Test
    void agentCorrelationAndCancellation() throws Exception {
        var ai = obj().put("operation", "suggestIntent");
        var ctx = ai.putObject("context").put("role", "button");
        var job = send("POST", "/ai-jobs", ai, id(), 202);
        assertThat(awaitJob(key(job, "id")).at("/result/intent").asText()).isEqualTo("本地建议");
        ctx.put("role", "unexpected");
        var stale = send("POST", "/ai-jobs", ai, id(), 202);
        assertThat(awaitJob(key(stale, "id")).path("errorCode").asText()).isEqualTo("AI_STALE");
        ctx.put("role", "slow");
        var slow = send("POST", "/ai-jobs", ai, id(), 202);
        post("/ai-jobs/" + key(slow, "id") + "/cancel", obj());
        Thread.sleep(450);
        assertThat(awaitJob(key(slow, "id")).get("status").asText()).isEqualTo("CANCELLED");
        ctx.put("cookie", "bad");
        send("POST", "/ai-jobs", ai, id(), 422);
    }

    @Test
    void blocksCrossSiteRequests() throws Exception {
        var req = MockMvcRequestBuilders.get("/api/v1/tasks")
                .header("Origin", "https://other.invalid")
                .header("X-ReAnchor-Client", "re-anchor-electron")
                .header("X-Request-Id", id());
        assertThat(mvc.perform(req).andReturn().getResponse().getStatus()).isEqualTo(403);
    }

    @Test
    void scheduleMergesMonthsAndConsumesOnePending() throws Exception {
        var plan = new CalendarPlan(LocalDateTime.parse("2026-01-31T09:00"), ZoneId.of("Asia/Shanghai"), "monthly", 1);
        assertThat(plan.at(1)).isEqualTo(Instant.parse("2026-02-28T01:00:00Z"));
        assertThat(plan.at(plan.dueIndex(Instant.parse("2026-05-02T00:00:00Z")) + 1))
                .isEqualTo(Instant.parse("2026-05-31T01:00:00Z"));
        session();
        var task = publish(false);
        String taskId = key(task, "id");
        var grant = post("/grants", consent(task, "schedule"));
        send(
                "PUT",
                "/tasks/" + taskId + "/schedule",
                obj().put("enabled", true).put("anchor", "2020-01-31T09:00:00"),
                id(),
                200);
        var pending = get("/pending-runs");
        assertThat(pending).hasSize(1);
        assertThat(pending.get(0).get("grantId")).isEqualTo(grant.get("id"));
        assertThat(pending.get(0).get("blockedReason").isNull()).isTrue();
        var run = post(
                "/runs",
                client().put("trigger", "schedule").put("taskId", taskId).put("grantId", key(grant, "id")));
        post(
                "/runs/" + key(run, "id") + "/transitions",
                client().put("status", "SUCCEEDED")
                        .put("targetChecked", true)
                        .put("hitCount", 1)
                        .put("decision", "matched"));
        assertThat(get("/pending-runs")).isEmpty();
        send("PUT", "/tasks/" + taskId + "/schedule", obj().put("enabled", false), id(), 200);
    }
}
