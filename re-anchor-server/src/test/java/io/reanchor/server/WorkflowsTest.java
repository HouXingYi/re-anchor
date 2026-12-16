package io.reanchor.server;

import static io.reanchor.server.infra.Json.*;
import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import io.reanchor.server.infra.Store;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.*;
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

@SpringBootTest(properties = "RA_ALLOWED_HOSTS=workbench.example, TEST.example")
@AutoConfigureMockMvc
@ActiveProfiles("test")
class WorkflowsTest {
    private static HttpServer agent;
    private static volatile JsonNode analyzed;

    @DynamicPropertySource
    static void settings(DynamicPropertyRegistry registry) throws IOException {
        TestDatabase.configure(registry);
        agent = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        agent.createContext("/analyze", exchange -> {
            analyzed = parse(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] response = bytes("{\"confidence\":83,\"source\":\"fixture\"}");
            exchange.sendResponseHeaders(200, response.length);
            exchange.getResponseBody().write(response);
            exchange.close();
        });
        agent.start();
        registry.add(
                "reanchor.agent-url",
                () -> "http://127.0.0.1:" + agent.getAddress().getPort());
    }

    @AfterAll
    static void stop() {
        if (agent != null) agent.stop(0);
    }

    @Autowired
    MockMvc mvc;

    @Autowired
    Store db;

    private String auth;
    private String env;
    private String policy;
    private String rule;
    private String target;

    private JsonNode send(String method, String path, JsonNode data, String token, int status) throws Exception {
        var req = MockMvcRequestBuilders.request(HttpMethod.valueOf(method), "/api/v1" + path)
                .header("X-ReAnchor-Client", "re-anchor-electron")
                .header("X-Request-Id", id())
                .header("Idempotency-Key", token)
                .contentType(MediaType.APPLICATION_JSON);
        if (auth != null && !path.equals("/login")) req.header("Authorization", "Bearer " + auth);
        if (data != null) req.content(data.toString());
        var response = mvc.perform(req).andReturn().getResponse();
        var json = response.getContentAsString(StandardCharsets.UTF_8);
        assertThat(response.getStatus())
                .describedAs(method + " " + path + " -> " + json)
                .isEqualTo(status);
        return parse(json);
    }

    private JsonNode get(String path) throws Exception {
        return send("GET", path, null, id(), 200);
    }

    private JsonNode post(String path, JsonNode data) throws Exception {
        return send("POST", path, data, id(), 200);
    }

    private JsonNode patch(String path, JsonNode data) throws Exception {
        return send("PATCH", path, data, id(), 200);
    }

    private JsonNode remove(String path) throws Exception {
        return send("DELETE", path, null, id(), 200);
    }

    private JsonNode listing() throws Exception {
        return get("/studio?envId=" + env);
    }

    private JsonNode todos() throws Exception {
        return listing().path("todos");
    }

    private JsonNode details() throws Exception {
        return get("/targets/" + target);
    }

    private ObjectNode capture(String selector) {
        var data = (ObjectNode)
                parse(
                        """
            {"name":"删除商品","url":"https://shop.test/products?id=9#/list","enabled":true,"mask":"overlay",
             "fingerprint":{"schemaVersion":1,"enginePolicy":"dom-v1","intent":"商品删除","scope":{"origin":"https://shop.test","pathPrefix":"/","roots":[]},
             "target":{"css":[".remove"],"cardinality":"one","must":[],"exclude":[],"signals":[{"kind":"name","equals":"删除","weight":4}]},
             "verify":{"ready":"documentReady","empty":"reject","coverage":"target"}},
             "appearance":{"kind":"region","css":"#dialog","reason":"打开确认弹窗"},
             "snapshot":{"html":"<button data-ra-id='n1'>删除</button>","expected":["n1"],"url":"https://shop.test/products?id=9#/list","viewport":"data:image/jpeg;base64,YWJj","crop":"data:image/jpeg;base64,Zm9v"}}
            """);
        data.withArray("/fingerprint/target/css").removeAll().add(selector);
        return data.put("ruleId", rule);
    }

    @BeforeEach
    void setup() throws Exception {
        auth = post("/login", obj().put("name", "测试用户")).path("token").asText();
        env = key(post("/environments", obj().put("name", "开发环境")), "id");
        var saved =
                post("/policies", obj().put("name", "商品管理").put("envId", env).put("enabled", true));
        policy = key(saved, "id");
        assertThat(yes(saved, "enabled")).isFalse();
        rule = key(
                post(
                        "/rules",
                        obj().put("name", "商品列表")
                                .put("pattern", "^https://shop[.]test/products[?]id=[0-9]+#/list$")
                                .put("policyId", policy)),
                "id");
        target = key(post("/targets", capture(".original")), "id");
    }

    @Test
    void bookmarksArePagedDeduplicatedAndScopedToTheCurrentAccount() throws Exception {
        assertThat(get("/bookmarks").path("total").asInt()).isEqualTo(1);
        var input = obj().put("name", "课程列表").put("url", "https://course.example/lessons?type=java#week-1");
        var created = post("/bookmarks", input);
        var bookmarkId = key(created, "id");
        assertThat(key(post("/bookmarks", input), "id")).isEqualTo(bookmarkId);
        var lookup = "/bookmarks/matches/" + hex(hash(bytes(input.path("url").asText())));
        assertThat(get(lookup).path("bookmark")).isEqualTo(created);
        var page = get("/bookmarks?size=1&page=99");
        assertThat(page.path("total").asInt()).isEqualTo(2);
        assertThat(page.path("page").asInt()).isEqualTo(2);
        assertThat(get("/bookmarks?q=lessons").path("items").get(0)).isEqualTo(created);
        send("POST", "/bookmarks", obj().put("name", "非法").put("url", "file:///tmp/demo"), id(), 422);
        var path = "/bookmarks/" + bookmarkId;
        send(
                "PATCH",
                path,
                obj().put("name", "重复").put("url", "https://www.bilibili.com/video/BV1VKVK66E8K/"),
                id(),
                409);
        var previous = auth;
        auth = post("/login", obj().put("name", "收藏隔离验证")).path("token").asText();
        assertThat(get("/bookmarks?q=lessons").path("total").asInt()).isZero();
        assertThat(get(lookup).path("bookmark").isNull()).isTrue();
        send("PATCH", path, input, id(), 404);
        send("DELETE", path, null, id(), 404);
        auth = previous;
        assertThat(patch(path, input.put("name", "重命名")).path("name").asText()).isEqualTo("重命名");
        remove(path);
        assertThat(get(lookup).path("bookmark").isNull()).isTrue();
    }

    @Test
    void canonicalNicknameSharesAnAccountButSessionsAreIndependent() throws Exception {
        var login = post("/login", obj().put("name", "　ＡBc  "));
        assertThat(login.path("name").asText()).isEqualTo("ABc");
        auth = login.path("token").asText();
        var me = get("/me");
        assertThat(me.has("token")).isFalse();
        assertThat(me.get("id")).isEqualTo(login.get("id"));
        String mine = key(post("/environments", obj().put("name", "我的环境")), "id");
        var other = post("/login", obj().put("name", "abc"));
        assertThat(other.get("id")).isEqualTo(me.get("id"));
        assertThat(other.get("token")).isNotEqualTo(login.get("token"));
        post("/logout", null);
        send("GET", "/me", null, id(), 401);
        auth = other.path("token").asText();
        assertThat(get("/environments/" + mine).path("name").asText()).isEqualTo("我的环境");
        assertThat(get("/me")).isEqualTo(me);
        db.write("update login_session set expires_at=? where token_hash=?", db.now(), hash(bytes(auth)));
        send("GET", "/me", null, id(), 401);
    }

    @Test
    void onlyValidSessionsCanAccessBusinessRoutes() throws Exception {
        auth = null;
        for (String path :
                new String[] {"/me", "/environments", "/studio?envId=" + env, "/capabilities", "/targets/" + target}) {
            send("GET", path, null, id(), 401);
        }
        send("POST", "/analyze", obj(), id(), 401);
        send("POST", "/captures", obj(), id(), 401);
        send("POST", "/observations", obj(), id(), 401);
        auth = "0".repeat(64);
        send("GET", "/environments", null, id(), 401);
        auth = "local";
        send("GET", "/environments", null, id(), 401);
    }

    @Test
    void namesUseUnicodeCodePointsAndV5HasAFixedOwner() throws Exception {
        for (String name : new String[] {"", " 　", "\u200B", "a\nb", "a".repeat(33)}) {
            send("POST", "/login", obj().put("name", name), id(), 422);
        }
        send("POST", "/login", obj().put("name", 1), id(), 422);
        var emojis = "😀".repeat(32);
        assertThat(post("/login", obj().put("name", emojis)).path("name").asText())
                .isEqualTo(emojis);
        assertThat(key(post("/login", obj().put("name", "本地用户")), "id")).isEqualTo("local");
    }

    @Test
    void simultaneousLoginsShareOneAccount() throws Exception {
        var ready = new CyclicBarrier(2);
        String name = "u" + id().substring(0, 12);
        Callable<JsonNode> login = () -> {
            ready.await(10, TimeUnit.SECONDS);
            return post("/login", obj().put("name", name));
        };
        try (var pool = Executors.newFixedThreadPool(2)) {
            var a = pool.submit(login);
            var b = pool.submit(login);
            JsonNode first = a.get(15, TimeUnit.SECONDS);
            JsonNode second = b.get(15, TimeUnit.SECONDS);
            assertThat(first.get("id")).isEqualTo(second.get("id"));
            assertThat(first.get("token")).isNotEqualTo(second.get("token"));
        }
    }

    @Test
    void otherAccountCannotReadMutateOrDeleteByResourceIds() throws Exception {
        active(true);
        for (int n = 0; n < 3; n++) event("miss" + n, false);
        String todoId = key(todos().get(0), "id");
        String sample = key(post("/targets/" + target + "/sample", obj()), "id");
        String firstUser = auth;
        var sharedKey = id();
        var body = obj().put("name", "同名环境");
        var first = send("POST", "/environments", body, sharedKey, 200);
        auth = post("/login", obj().put("name", "第二人" + id().substring(0, 10)))
                .path("token")
                .asText();
        assertThat(get("/environments")).isEmpty();
        var second = send("POST", "/environments", body, sharedKey, 200);
        assertThat(first.get("id")).isNotEqualTo(second.get("id"));
        assertThat(second.has("duplicate")).isFalse();
        assertThat(get("/environments")).hasSize(1);
        for (String path : new String[] {
            "/studio?envId=" + env,
            "/environments/" + env,
            "/targets/" + target,
            "/cases/" + sample,
            "/reports?envId=" + env
        }) send("GET", path, null, id(), 404);
        for (String path : new String[] {
            "/environments/" + env, "/policies/" + policy, "/rules/" + rule, "/targets/" + target, "/cases/" + sample
        }) {
            send("PATCH", path, obj().put("name", "改名"), id(), 404);
            send("DELETE", path, null, id(), 404);
        }
        send("DELETE", "/todos/" + todoId, null, id(), 404);
        for (String path : new String[] {
            "/targets/" + target + "/repair", "/targets/" + target + "/recapture", "/targets/" + target + "/sample"
        }) send("POST", path, capture(".other").put("revision", 1), id(), 404);
        send("POST", "/targets", capture(".other"), id(), 404);
        send("POST", "/rules", obj().put("policyId", policy), id(), 404);
        for (String path : new String[] {"/policies", "/cases", "/reports"})
            send("POST", path, obj().put("envId", env), id(), 404);
        var data = batch();
        data.putArray("targets").add(capture(".other"));
        send("POST", "/captures", data, id(), 404);
        data.put("envId", key(second, "id"));
        send("POST", "/captures", data, id(), 404);
        assertThat(yes(event("intruder", true), "recorded")).isFalse();
        auth = firstUser;
        assertThat(todos()).hasSize(1);
        assertThat(details().path("visits").asInt()).isEqualTo(3);
        assertThat(details().path("revision").asInt()).isOne();
        assertThat(get("/cases/" + sample).path("source").asText()).isEqualTo("snapshot");
    }

    private ObjectNode batch() {
        return obj().put("envId", env)
                .put("policyId", policy)
                .put("ruleId", rule)
                .put("pattern", "^https://shop[.]test/.*$");
    }

    @Test
    void oneCommandSavesEntireDraftOrNothing() throws Exception {
        var data = obj().put("envId", env)
                .put("policyName", "新策略")
                .put("ruleName", "商品")
                .put("pattern", "^https://shop[.]test/.*$");
        var bad = capture(".second").put("mask", "unsupported");
        data.putArray("targets").add(capture(".first")).add(bad);
        send("POST", "/captures", data, id(), 422);
        assertThat(listing().path("policies")).hasSize(1);
        assertThat(listing().path("rules")).hasSize(1);
        assertThat(listing().path("targets")).hasSize(1);
        bad.put("mask", "blur");
        String token = id();
        var saved = send("POST", "/captures", data, token, 200);
        assertThat(saved.at("/policy/enabled").asBoolean()).isFalse();
        assertThat(saved.at("/rule/policyId")).isEqualTo(saved.at("/policy/id"));
        assertThat(saved.path("targets")).hasSize(2);
        assertThat(saved.at("/targets/1/ruleId")).isEqualTo(saved.at("/rule/id"));
        assertThat(saved.toString()).doesNotContain("base64");
        assertThat(yes(send("POST", "/captures", data, token, 200), "duplicate"))
                .isTrue();
        assertThat(listing().path("targets")).hasSize(3);
    }

    @Test
    void simultaneousRetriesReceiveOneSavedDraft() throws Exception {
        String token = id();
        var data = batch();
        data.putArray("targets").add(capture(".one")).add(capture(".two"));
        var ready = new CyclicBarrier(2);
        Callable<JsonNode> save = () -> {
            ready.await(10, TimeUnit.SECONDS);
            return send("POST", "/captures", data, token, 200);
        };
        try (var pool = Executors.newFixedThreadPool(2)) {
            var first = pool.submit(save);
            var second = pool.submit(save);
            JsonNode a = first.get(15, TimeUnit.SECONDS);
            JsonNode b = second.get(15, TimeUnit.SECONDS);
            assertThat(yes(a, "duplicate")).isNotEqualTo(yes(b, "duplicate"));
            assertThat(a.at("/targets/0/id")).isEqualTo(b.at("/targets/0/id"));
        }
        assertThat(listing().path("targets")).hasSize(3);
    }

    @Test
    void batchCannotMoveExistingTargetsAcrossRulesOrEnvironments() throws Exception {
        var other = key(post("/environments", obj().put("name", "另一个环境")), "id");
        var draft = batch().put("envId", other);
        var edited = capture(".changed").put("id", target).put("revision", 1);
        draft.putArray("targets").add(edited);
        send("POST", "/captures", draft, id(), 422);
        var otherPolicy = key(post("/policies", obj().put("envId", other).put("name", "其他策略")), "id");
        draft.put("policyId", otherPolicy);
        send("POST", "/captures", draft, id(), 422);
        var otherRule = post(
                "/rules",
                obj().put("name", "其他规则").put("policyId", otherPolicy).put("pattern", "^https://shop[.]test/.*$"));
        draft.put("ruleId", key(otherRule, "id"));
        send("POST", "/captures", draft, id(), 422);
        assertThat(get("/studio?envId=" + other).path("targets")).isEmpty();
        assertThat(details().path("revision").asInt()).isOne();
        assertThat(details().path("ruleId").asText()).isEqualTo(rule);
    }

    @Test
    void editingOneTargetOnSharedRuleSplitsAndThenReusesExactPattern() throws Exception {
        String sibling = key(post("/targets", capture(".other")), "id");
        var data = batch().put("scope", "current").put("expectedPattern", "stale");
        data.putArray("targets")
                .add(capture(".changed").put("id", target).put("revision", 1).put("mask", "blur"))
                .add(capture(".add"));
        send("POST", "/captures", data, id(), 409);
        data.put("expectedPattern", listing().at("/rules/0/pattern").asText());
        var saved = post("/captures", data);
        String split = key(saved.path("rule"), "id");
        assertThat(split).isNotEqualTo(rule);
        assertThat(saved.at("/targets/0/id").asText()).isEqualTo(target);
        assertThat(saved.at("/targets/0/revision").asInt()).isEqualTo(2);
        assertThat(saved.at("/targets/0/mask").asText()).isEqualTo("blur");
        assertThat(saved.at("/targets/1/ruleId").asText()).isEqualTo(split);
        assertThat(get("/targets/" + sibling).path("ruleId").asText()).isEqualTo(rule);
        assertThat(get("/targets/" + sibling).path("revision").asInt()).isOne();
        var again = batch();
        again.putArray("targets").add(capture(".another"));
        assertThat(post("/captures", again).at("/rule/id").asText()).isEqualTo(split);
        assertThat(listing().path("rules")).hasSize(2);
    }

    @Test
    void allScopeChecksRevisionBeforeChangingOtherTargetsAndResetsOnce() throws Exception {
        var sibling = key(post("/targets", capture(".other")), "id");
        var data = batch().put("scope", "all");
        var edited = capture(".changed").put("id", target).put("revision", 2);
        data.putArray("targets").add(edited);
        send("POST", "/captures", data, id(), 409);
        assertThat(listing().at("/rules/0/pattern").asText()).contains("[?]id=");
        assertThat(get("/targets/" + sibling).path("revision").asInt()).isOne();
        edited.put("revision", 1);
        assertThat(post("/captures", data).at("/rule/id").asText()).isEqualTo(rule);
        assertThat(details().path("revision").asInt()).isEqualTo(2);
        assertThat(get("/targets/" + sibling).path("revision").asInt()).isEqualTo(2);
    }

    @Test
    void failedCaptureCanBeLabeledLaterWithoutPublishingATarget() throws Exception {
        var data = capture(".bad").put("envId", env);
        data.remove("fingerprint");
        data.withArray("/snapshot/expected").removeAll();
        data.putObject("report").put("reason", "未匹配到元素");
        var path = "/cases/" + key(post("/cases", data), "id");
        assertThat(get(path).has("fingerprint")).isFalse();
        assertThat(get(path).at("/snapshot/expected")).isEmpty();
        var marks = obj();
        var labels = marks.putArray("expected").add("absent");
        send("PATCH", path, marks, id(), 422);
        labels.removeAll().add("n1").add("n1");
        send("PATCH", path, marks, id(), 422);
        labels.removeAll().add("n1");
        assertThat(patch(path, marks).path("source").asText()).isEqualTo("snapshot");
        assertThat(get(path).at("/snapshot/expected")).isEqualTo(labels);
        assertThat(get(path).at("/report/reason").asText()).isEqualTo("未匹配到元素");
        assertThat(listing().path("targets")).hasSize(1);
    }

    private void active(boolean value) throws Exception {
        patch("/policies/" + policy, obj().put("enabled", value));
    }

    private JsonNode event(String opportunity, boolean hit) throws Exception {
        return post(
                "/observations",
                obj().put("targetId", target)
                        .put("revision", 1)
                        .put("opportunityId", opportunity)
                        .put("hit", hit));
    }

    @Test
    void studioReturnsOnlyThisEnvironmentAndNoImages() throws Exception {
        var data = listing();
        assertThat(data.path("targets")).hasSize(1);
        assertThat(data.at("/targets/0/ruleId").asText()).isEqualTo(rule);
        assertThat(data.at("/rules/0/pattern").asText()).contains("[?]id=", "#/list");
        assertThat(data.toString()).doesNotContain("base64", "snapshot");
        assertThat(details().at("/snapshot/expected/0").asText()).isEqualTo("n1");
        var other = key(post("/environments", obj().put("name", "另一个环境")), "id");
        assertThat(get("/studio?envId=" + other).path("targets")).isEmpty();
        patch("/environments/" + env, obj().put("name", "重命名"));
        assertThat(get("/environments/" + env).path("name").asText()).isEqualTo("重命名");
        send("DELETE", "/environments/" + env + "?partitionCleared=true", null, id(), 409);
        remove("/policies/" + policy);
        assertThat(listing().path("targets")).isEmpty();
        assertThat(listing().path("rules")).isEmpty();
        remove("/environments/" + env + "?partitionCleared=true");
    }

    @Test
    void uniqueOpportunityAndTenSampleWindow() throws Exception {
        assertThat(yes(event("off", false), "recorded")).isFalse();
        active(true);
        assertThat(yes(event("once", false), "recorded")).isTrue();
        assertThat(yes(event("once", true), "recorded")).isTrue();
        assertThat(yes(event("once", false), "recorded")).isFalse();
        assertThat(yes(event("once", true), "recorded")).isFalse();
        for (int i = 0; i < 10; i++) event("op" + i, i % 2 == 0);
        var state = details();
        assertThat(state.path("visits").asInt()).isEqualTo(11);
        assertThat(state.path("hits").asInt()).isEqualTo(6);
        assertThat(state.path("health").asInt()).isEqualTo(50);
        assertThat(state.path("lastHitAt").asText()).endsWith("Z");
        assertThat(todos()).isEmpty();
        patch("/targets/" + target, obj().put("enabled", false).put("mask", "blur"));
        assertThat(yes(event("off-2", true), "recorded")).isFalse();
        assertThat(details().path("mask").asText()).isEqualTo("blur");
        patch("/targets/" + target, parse("{\"enabled\":true,\"appearance\":{\"kind\":\"none\"}}"));
        assertThat(yes(
                        post(
                                "/observations",
                                obj().put("targetId", target)
                                        .put("revision", 2)
                                        .put("opportunityId", "disabled")
                                        .put("hit", true)),
                        "recorded"))
                .isFalse();
    }

    @Test
    void threeMissesCreateOneTodoAndThreeHitsResolveIt() throws Exception {
        active(true);
        event("a", false);
        event("b", false);
        assertThat(todos()).isEmpty();
        event("c", false);
        assertThat(todos()).hasSize(1);
        event("d", false);
        event("e", true);
        event("f", true);
        assertThat(todos()).hasSize(1);
        event("g", true);
        assertThat(todos()).isEmpty();
        event("h", false);
        event("i", false);
        event("j", false);
        assertThat(todos()).hasSize(1);
        event("j", true);
        assertThat(todos()).isEmpty();
    }

    @Test
    void ignoredMissesNeedAFreshStreak() throws Exception {
        active(true);
        for (int n = 0; n < 3; n++) event("miss" + n, false);
        remove("/todos/" + key(todos().get(0), "id"));
        event("ignored", false);
        assertThat(todos()).isEmpty();
        event("ok", true);
        for (int n = 0; n < 3; n++) event("again" + n, false);
        assertThat(todos()).hasSize(1);
    }

    @Test
    void confirmedRepairReplacesTargetAndFreezesBothCases() throws Exception {
        active(true);
        for (int n = 0; n < 3; n++) event("miss" + n, false);
        var sample = post("/targets/" + target + "/sample", obj());
        var data = capture(".new").put("revision", 1);
        data.putObject("report").put("confidence", 88);
        data.withObject("/snapshot")
                .put("html", "<a data-ra-id='x'>移除</a>")
                .withArray("expected")
                .removeAll()
                .add("x");
        String request = id();
        var path = "/targets/" + target + "/repair";
        var result = send("POST", path, data, request, 200);
        assertThat(result.path("revision").asInt()).isEqualTo(2);
        assertThat(result.has("snapshot")).isFalse();
        assertThat(result.path("health").isNull()).isTrue();
        assertThat(result.path("hits").asInt()).isZero();
        assertThat(result.path("visits").asInt()).isZero();
        assertThat(todos()).isEmpty();
        assertThat(yes(event("obsolete", true), "recorded")).isFalse();
        assertThat(yes(send("POST", path, data, request, 200), "duplicate")).isTrue();
        send("POST", path, data, id(), 409);
        send("POST", path, data.put("revision", 2), request, 409);
        assertThat(listing().path("cases")).hasSize(2);
        var repaired = details();
        assertThat(repaired.at("/snapshot/expected/0").asText()).isEqualTo("x");
        assertThat(repaired.at("/report/confidence").asInt()).isEqualTo(88);
        var first = listing().path("cases").get(0);
        if (!"healing".equals(first.path("source").asText()))
            first = listing().path("cases").get(1);
        assertThat(first.path("source").asText()).isEqualTo("healing");
        send("PATCH", "/cases/" + key(first, "id"), parse("{\"expected\":[]}"), id(), 422);
        remove("/rules/" + rule);
        var healed = get("/cases/" + key(first, "id"));
        assertThat(healed.at("/before/fingerprint/target/css/0").asText()).isEqualTo(".original");
        assertThat(healed.at("/before/snapshot/expected/0").asText()).isEqualTo("n1");
        assertThat(healed.at("/fingerprint/target/css/0").asText()).isEqualTo(".new");
        var manual = get("/cases/" + key(sample, "id"));
        assertThat(manual.at("/fingerprint/target/css/0").asText()).isEqualTo(".original");
        remove("/cases/" + key(sample, "id"));
        assertThat(listing().path("cases")).hasSize(1);
    }

    @Test
    void aBadRepairRollsBackAndRecaptureIsNotAnAiCase() throws Exception {
        var data = capture(".new").put("revision", 1);
        var targetPath = "/targets/" + target;
        send("POST", targetPath + "/repair", data, id(), 422);
        data.putObject("report").put("confidence", 90).put("question", "您要哪一个入口？");
        send("POST", targetPath + "/repair", data, id(), 422);
        data.putObject("report").put("confidence", 90);
        data.putObject("appearance").put("kind", "region");
        send("POST", targetPath + "/repair", data, id(), 422);
        assertThat(listing().path("cases")).isEmpty();
        assertThat(details().at("/fingerprint/target/css/0").asText()).isEqualTo(".original");
        post(targetPath + "/recapture", capture(".manual").put("revision", 1));
        assertThat(details().at("/fingerprint/target/css/0").asText()).isEqualTo(".manual");
        assertThat(details().has("report")).isFalse();
        assertThat(listing().path("cases")).isEmpty();
    }

    @Test
    void changedPatternStartsNewWindowAndCascadesDelete() throws Exception {
        active(true);
        event("visit", true);
        patch("/rules/" + rule, obj().put("pattern", "^https://shop[.]test/.*$"));
        assertThat(details().path("visits").asInt()).isZero();
        assertThat(yes(event("late", true), "recorded")).isFalse();
        remove("/targets/" + target);
        assertThat(listing().path("targets")).isEmpty();
    }

    private ObjectNode layoutCapture() {
        var data = capture(".feed > .card").put("name", "大图右侧的卡片");
        var fp = data.withObject("/fingerprint").put("intent", "屏蔽大图右侧六张卡片");
        fp.putObject("region").put("css", ".feed").put("cardinality", "one");
        var cards = fp.withObject("/target").put("cardinality", "many");
        cards.putArray("signals");
        cards.putObject("layoutGroup")
                .put("anchorCss", ".hero")
                .put("side", "right")
                .put("rows", 2)
                .put("columns", 3);
        var snapshot = data.withObject("/snapshot");
        var expected = snapshot.putArray("expected");
        var html = new StringBuilder("<div class='feed'><aside class='hero'></aside>");
        for (int i = 1; i <= 6; i++) {
            expected.add("n" + i);
            html.append("<div class='card' data-ra-id='n").append(i).append("'></div>");
        }
        snapshot.put("html", html.append("</div>").toString());
        return data;
    }

    @Test
    void savesLayoutSelectionsWithoutChangingTheGridSize() throws Exception {
        var data = layoutCapture();
        var group = data.withObject("/fingerprint/target/layoutGroup");
        var expected = data.withArray("/snapshot/expected");
        group.put("row", 2);
        expected.removeAll().add("n4").add("n5").add("n6");
        assertThat(post("/targets", data).at("/fingerprint/target/layoutGroup")).isEqualTo(group);
        group.remove("row");
        group.put("column", 3);
        expected.removeAll().add("n3").add("n6");
        assertThat(post("/targets", data).at("/fingerprint/target/layoutGroup")).isEqualTo(group);
        group.put("row", 2);
        expected.removeAll().add("n6");
        assertThat(post("/targets", data).at("/fingerprint/target/layoutGroup")).isEqualTo(group);

        group.put("row", 3);
        send("POST", "/targets", data, id(), 422);
        group.put("row", 0);
        send("POST", "/targets", data, id(), 422);
        group.put("row", 1).put("column", 4);
        send("POST", "/targets", data, id(), 422);
        group.put("column", 1.5);
        send("POST", "/targets", data, id(), 422);
    }

    @Test
    void savesOneLayoutGroupAndRejectsInvalidBoundaries() throws Exception {
        var data = layoutCapture();
        var fp = data.withObject("/fingerprint");
        var cards = fp.withObject("/target");
        var group = cards.withObject("/layoutGroup");
        var saved = post("/targets", data);
        var detail = get("/targets/" + key(saved, "id"));
        assertThat(detail.at("/fingerprint/target/layoutGroup")).isEqualTo(group);
        assertThat(detail.at("/snapshot/expected")).hasSize(6);

        fp.put("mode", "many");
        post("/targets", data);
        fp.put("mode", "specific");
        send("POST", "/targets", data, id(), 422);
        fp.remove("mode");
        group.put("rows", 1);
        send("POST", "/targets", data, id(), 422);
        group.put("rows", 2).put("columns", 7);
        send("POST", "/targets", data, id(), 422);
        group.put("columns", 3).put("side", "above");
        send("POST", "/targets", data, id(), 422);
        group.put("side", "left").put("anchorCss", " ");
        send("POST", "/targets", data, id(), 422);
        group.put("anchorCss", ".hero");
        cards.put("cardinality", "one");
        send("POST", "/targets", data, id(), 422);
        cards.put("cardinality", "many");
        fp.remove("region");
        send("POST", "/targets", data, id(), 422);
    }

    @Test
    void rejectsInvalidCapturesAndPatterns() throws Exception {
        var data = capture(".bad");
        data.withArray("/snapshot/expected").removeAll();
        send("POST", "/targets", data, id(), 422);
        send("POST", "/targets", capture(".bad").put("mask", "hide"), id(), 422);
        send("PATCH", "/rules/" + rule, obj().put("pattern", "["), id(), 422);
        var bad = capture(".test");
        bad.withObject("/fingerprint").put("mode", "position").put("position", 0);
        send("POST", "/targets", bad, id(), 422);
        var valid = capture(".test");
        valid.withObject("/fingerprint")
                .put("mode", "condition")
                .putObject("condition")
                .put("css", ".stock")
                .put("op", "lt")
                .put("value", "12");
        var terms = valid.withArray("/fingerprint/condition/and");
        for (int i = 0; i < 3; i++)
            terms.addObject().put("css", ".state").put("op", "equals").put("value", "启用");
        post("/targets", valid);
        terms.add(terms.get(0).deepCopy());
        send("POST", "/targets", valid, id(), 422);
        terms.remove(3);
        ((ObjectNode) terms.get(0)).putArray("and");
        send("POST", "/targets", valid, id(), 422);
        assertThat(listing().path("targets")).hasSize(2);
    }

    @Test
    void reportsPreserveSdkAndData() throws Exception {
        var data = obj().put("envId", env).put("sdkVersion", "0.2.0");
        data.putArray("results").addObject().put("name", "编辑").put("result", "pass");
        var saved = post("/reports", data);
        assertThat(get("/reports?envId=" + env).get(0)).isEqualTo(saved);
    }

    @Test
    void analyzeIsSynchronousAndDoesNotStartARepair() throws Exception {
        var input = capture(".new").put("operation", "repair");
        input.set("before", details());
        var result = post("/analyze", input);
        assertThat(result.path("confidence").asInt()).isEqualTo(83);
        assertThat(analyzed).isEqualTo(input);
        var draft = obj().put("operation", "configure").put("intent", "屏蔽删除按钮");
        draft.putArray("elements").addObject().put("id", "n1");
        post("/analyze", draft);
        assertThat(analyzed).isEqualTo(draft);
        assertThat(details().path("revision").asInt()).isOne();
        assertThat(listing().path("cases")).isEmpty();
    }

    @Test
    void domAndImagesCanExceedTheOldTwoMiBLimit() throws Exception {
        var data = capture(".large");
        String viewport = "data:image/jpeg;base64," + "YWJj".repeat(550000);
        data.withObject("/snapshot").put("viewport", viewport);
        var result = post("/targets", data);
        assertThat(get("/targets/" + key(result, "id")).at("/snapshot/viewport").asText())
                .isEqualTo(viewport);
        assertThat(listing().toString()).doesNotContain("data:image");
    }

    @Test
    void hostsMustBeLocalOrExplicitlyAllowed() throws Exception {
        for (String host :
                new String[] {"127.0.0.1", "localhost", "workbench.example", "test.example", "other.example"}) {
            var req = MockMvcRequestBuilders.get("/api/v1/me")
                    .header("X-ReAnchor-Client", "re-anchor-electron")
                    .header("X-Request-Id", id())
                    .header("Authorization", "Bearer " + auth)
                    .with(request -> {
                        request.setServerName(host);
                        return request;
                    });
            assertThat(mvc.perform(req).andReturn().getResponse().getStatus())
                    .isEqualTo(host.equals("other.example") ? 403 : 200);
        }
    }

    @Test
    void boundaryRejectsBrowserPages() throws Exception {
        var response = mvc.perform(
                        MockMvcRequestBuilders.get("/api/v1/studio").header("Origin", "https://site.example"))
                .andReturn()
                .getResponse();
        assertThat(response.getStatus()).isEqualTo(403);
        var document = get("/openapi");
        java.nio.file.Files.writeString(java.nio.file.Path.of("target", "spring-openapi.json"), document.toString());
        var openapi = document.path("paths");
        assertThat(openapi.has("/api/v1/studio")).isTrue();
        assertThat(openapi.has("/api/v1/runs")).isFalse();
        assertThat(openapi.has("/api/v1/schedules")).isFalse();
    }
}
