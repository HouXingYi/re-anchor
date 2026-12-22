package io.reanchor.server;

import static io.reanchor.server.common.json.Json.*;
import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import io.reanchor.server.persistence.Store;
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

/**
 * 【端到端全栈集成测试】启动完整 Spring Boot 应用上下文（含 Filter、Interceptor、Controller、Service、JdbcTemplate、Flyway），
 * 使用 {@link MockMvc} 模拟桌面端 HTTP 请求，配合 {@link TestDatabase}（默认内存 H2，支持切换独立 MySQL）和本地桩 AI 服务，
 * 全面验证全链路业务契约、多账号数据隔离、并发锁/幂等、乐观锁冲突、指纹/快照边界校验以及 OpenAPI 路由收敛。
 */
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
             "snapshot":{"html":"<button data-ra-id='n1'>删除</button>","expected":["n1"],"url":"https://shop.test/products?id=9#/list","viewport":"data:image/jpeg;base64,YWJj","crop":"data:image/jpeg;base64,Zm9v"}}
            """);
        data.withArray("/fingerprint/target/css").removeAll().add(selector);
        return data.put("ruleId", rule);
    }

    @BeforeEach
    void setup() throws Exception {
        auth = post("/login", obj().put("name", "测试用户" + id().substring(0, 12)))
                .path("token")
                .asText();
        env = key(get("/workspace"), "id");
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
    void capturePageCreatesAnActivePolicyOrKeepsExistingPolicyState() throws Exception {
        var data = obj().put("envId", env)
                .put("policyName", "整页屏蔽")
                .put("ruleName", "订单详情")
                .put("url", "https://shop.test/orders")
                .put("blockPage", true)
                .put("pattern", "^https://shop[.]test/orders$");
        var start = listing();
        send("POST", "/captures", data.deepCopy().put("pattern", "(?=a)"), id(), 422);
        send("POST", "/captures", data.deepCopy().put("ruleId", rule), id(), 422);
        assertThat(listing()).isEqualTo(start);
        var saved = post("/captures", data);
        assertThat(saved.path("rule").path("blockPage").asBoolean()).isTrue();
        assertThat(saved.path("policy").path("enabled").asBoolean()).isTrue();
        assertThat(saved.path("targets").size()).isZero();
        data.remove("policyName");
        data.put("policyId", policy);
        var paused = post("/captures", data);
        assertThat(paused.path("policy").path("enabled").asBoolean()).isFalse();
        assertThat(post("/captures", data).path("rule")).isEqualTo(paused.path("rule"));
        assertThat(listing().path("targets")).isEqualTo(start.path("targets"));
    }

    @Test
    void pageRulesWorkWithoutTargetsAndDefaultToElementOnly() throws Exception {
        assertThat(listing().path("rules").get(0).path("blockPage").isBoolean()).isTrue();
        assertThat(listing().path("rules").get(0).path("blockPage").asBoolean()).isFalse();
        var page = post(
                "/rules",
                obj().put("policyId", policy)
                        .put("name", "整页")
                        .put("pattern", "^https://shop[.]test/secret")
                        .put("blockPage", true));
        assertThat(yes(page, "blockPage")).isTrue();
        var path = "/rules/" + key(page, "id");
        assertThat(yes(patch(path, obj().put("name", "禁止访问")), "blockPage")).isTrue();
        assertThat(listing().path("rules").findValuesAsText("blockPage")).containsExactlyInAnyOrder("true", "false");
        send("PATCH", path, obj().put("pattern", "a(?=b)"), id(), 422);
        send("POST", "/targets", capture(".test").put("ruleId", key(page, "id")), id(), 422);
        send("PATCH", path, obj().put("blockPage", "false"), id(), 422);
        assertThat(yes(patch(path, obj().put("blockPage", false)), "blockPage")).isFalse();
    }

    private void legacyWorkspace(String id) throws Exception {
        db.write(
                "insert into environment(id,owner_id,name,partition_key,state) values(?,?,?,?,'ACTIVE')",
                id,
                key(get("/me"), "id"),
                "历史工作区",
                "persist:ra-" + id);
    }

    /** 验证书签分页、页码越界夹紧、按 URL 去重、哈希匹配、非法协议拒绝、409 冲突与多账号严格隔离。 */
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

    /** 验证全角/大小写规范化后的昵称共享同一账号，但各端登录签发独立 token，单端登出或过期不影响其他会话。 */
    @Test
    void canonicalNicknameSharesAnAccountButSessionsAreIndependent() throws Exception {
        var login = post("/login", obj().put("name", "　ＡBc  "));
        assertThat(login.path("name").asText()).isEqualTo("ABc");
        auth = login.path("token").asText();
        var me = get("/me");
        assertThat(me.has("token")).isFalse();
        assertThat(me.get("id")).isEqualTo(login.get("id"));
        var mine = get("/workspace");
        var other = post("/login", obj().put("name", "abc"));
        assertThat(other.get("id")).isEqualTo(me.get("id"));
        assertThat(other.get("token")).isNotEqualTo(login.get("token"));
        post("/logout", null);
        send("GET", "/me", null, id(), 401);
        auth = other.path("token").asText();
        assertThat(get("/workspace")).isEqualTo(mine);
        assertThat(get("/me")).isEqualTo(me);
        db.write(
                "update login_session set expires_at=? where token_hash=?",
                java.sql.Timestamp.from(db.instant().minusSeconds(1)),
                hash(bytes(auth)));
        send("GET", "/me", null, id(), 401);
    }

    /** 验证未登录、伪造 64 位 hex token 或非合法格式令牌访问业务路由一律返回 401。 */
    @Test
    void onlyValidSessionsCanAccessBusinessRoutes() throws Exception {
        auth = null;
        for (String path : new String[] {
            "/me", "/workspace", "/workspace/" + env, "/studio?envId=" + env, "/capabilities", "/targets/" + target
        }) {
            send("GET", path, null, id(), 401);
        }
        send("POST", "/analyze", obj(), id(), 401);
        send("POST", "/captures", obj(), id(), 401);
        auth = "0".repeat(64);
        send("GET", "/workspace", null, id(), 401);
        auth = "local";
        send("GET", "/workspace", null, id(), 401);
    }

    /** 验证昵称长度按 Unicode 码点计数（支持 32 个 Emoji），拒绝空白/零宽/控制字符，且“本地用户”映射到固定账号 local。 */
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

    /** 验证两线程同时用同一新昵称首次登录时，经全局单行锁串行化后只创建一个账号并各自获得独立 token。 */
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

    /** 验证多账号 IDOR 防护与幂等键账号隔离：他人无法按 ID 读写删本账号资源（一律 404），且相同幂等键跨账号互不影响。 */
    @Test
    void otherAccountCannotReadMutateOrDeleteByResourceIds() throws Exception {
        String firstUser = auth;
        var sharedKey = id();
        var first = send("POST", "/policies", obj().put("envId", env).put("name", "同名策略"), sharedKey, 200);
        auth = post("/login", obj().put("name", "第二人" + id().substring(0, 10)))
                .path("token")
                .asText();
        String other = key(get("/workspace"), "id");
        assertThat(other).isNotEqualTo(env);
        assertThat(get("/workspace?resumeEnvId=" + env)).isEqualTo(get("/workspace"));
        var second = send("POST", "/policies", obj().put("envId", other).put("name", "同名策略"), sharedKey, 200);
        assertThat(first.get("id")).isNotEqualTo(second.get("id"));
        assertThat(second.has("duplicate")).isFalse();
        for (String path : new String[] {"/studio?envId=" + env, "/workspace/" + env, "/targets/" + target})
            send("GET", path, null, id(), 404);
        for (String path : new String[] {"/policies/" + policy, "/rules/" + rule, "/targets/" + target}) {
            send("PATCH", path, obj().put("name", "改名"), id(), 404);
            send("DELETE", path, null, id(), 404);
        }
        send("POST", "/targets/" + target + "/recapture", capture(".other").put("revision", 1), id(), 404);
        send("POST", "/targets", capture(".other"), id(), 404);
        send("POST", "/rules", obj().put("policyId", policy), id(), 404);
        send("POST", "/policies", obj().put("envId", env), id(), 404);
        var data = batch();
        data.putArray("targets").add(capture(".other"));
        send("POST", "/captures", data, id(), 404);
        data.put("envId", other);
        send("POST", "/captures", data, id(), 404);
        auth = firstUser;
        assertThat(key(get("/workspace"), "id")).isEqualTo(env);
        assertThat(details().path("revision").asInt()).isOne();
    }

    private ObjectNode batch() {
        return obj().put("envId", env)
                .put("policyId", policy)
                .put("ruleId", rule)
                .put("pattern", "^https://shop[.]test/.*$");
    }

    /** 验证 /captures 单事务原子性（任一目标失败则策略/规则全部回滚）以及成功后的幂等重放（duplicate=true）。 */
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

    /** 验证同一账号携相同 Idempotency-Key 并发重试时，经 app_user 行锁串行化后仅落库一次且一方收到 duplicate=true。 */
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

    /** 验证批量草稿保存禁止将已有目标跨规则或跨工作区挪动（拒绝 422 且不改变原目标版本与归属）。 */
    @Test
    void batchCannotMoveExistingTargetsAcrossRulesOrEnvironments() throws Exception {
        var other = id();
        legacyWorkspace(other);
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

    /** 验证共享规则下按 scope=current 编辑单目标时先校验 expectedPattern、再分裂新规则保护兄弟目标，后续同正则自动复用分裂规则。 */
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

    /** 验证 scope=all 在目标 revision 冲突时整事务回滚；校验通过后原地改规则并确保当前目标与兄弟目标版本各自只递增一次。 */
    @Test
    void allScopeChecksRevisionBeforeChangingOtherTargetsAndUpdatesRevisionOnce() throws Exception {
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

    /** 验证老用户首次解析主工作区时优先固定到已有策略的工作区，并允许通过 resumeEnvId 临时恢复名下其他历史工作区。 */
    @Test
    void firstWorkspaceResolutionReusesExistingPoliciesAndLetsAnOwnerResumeAnotherLegacyWorkspace() throws Exception {
        auth = post("/login", obj().put("name", "历史用户" + id().substring(0, 12)))
                .path("token")
                .asText();
        var empty = "a-" + id();
        var populated = "z-" + id();
        legacyWorkspace(empty);
        legacyWorkspace(populated);
        var existing = post("/policies", obj().put("envId", populated).put("name", "历史策略"));
        assertThat(key(get("/workspace?resumeEnvId=" + empty), "id")).isEqualTo(empty);
        assertThat(key(get("/workspace"), "id")).isEqualTo(populated);
        assertThat(get("/studio?envId=" + empty).path("policies")).isEmpty();
        assertThat(get("/studio?envId=" + populated).at("/policies/0")).isEqualTo(existing);
        assertThat(key(get("/workspace/" + empty), "id")).isEqualTo(empty);

        post("/policies", obj().put("envId", empty).put("name", "其他历史策略"));
        assertThat(key(get("/workspace"), "id")).isEqualTo(populated);
        assertThat(key(get("/workspace?resumeEnvId=" + id()), "id")).isEqualTo(populated);
    }

    /** 验证新账号两线程并发首次访问 GET /workspace 时，经 app_user 行锁保护仅创建一个默认工作区。 */
    @Test
    void simultaneousFirstAccessCreatesOneWorkspacePerAccount() throws Exception {
        var login = post("/login", obj().put("name", "并发用户" + id().substring(0, 12)));
        auth = login.path("token").asText();
        var ready = new CyclicBarrier(2);
        Callable<JsonNode> resolve = () -> {
            ready.await(10, TimeUnit.SECONDS);
            return get("/workspace");
        };
        try (var pool = Executors.newFixedThreadPool(2)) {
            var first = pool.submit(resolve);
            var second = pool.submit(resolve);
            var workspace = first.get(15, TimeUnit.SECONDS);
            assertThat(workspace).isEqualTo(second.get(15, TimeUnit.SECONDS));
            assertThat(workspace.path("name").asText()).isEqualTo("默认工作区");
            assertThat(get("/workspace")).isEqualTo(workspace);
        }
        assertThat(db.list("select id from environment where owner_id=?", key(login, "id")))
                .hasSize(1);
    }

    /** 验证 /studio 仅返回当前工作区热数据（绝不包含 base64 截图等冷字段），且删除策略触发外键级联清理规则与目标。 */
    @Test
    void studioReturnsOnlyThisWorkspaceAndNoImages() throws Exception {
        var data = listing();
        assertThat(data.path("targets")).hasSize(1);
        assertThat(data.at("/targets/0/ruleId").asText()).isEqualTo(rule);
        assertThat(data.at("/rules/0/pattern").asText()).contains("[?]id=", "#/list");
        assertThat(data.toString()).doesNotContain("base64", "snapshot", "cases", "todos", "appearance", "health");
        assertThat(details().at("/snapshot/expected/0").asText()).isEqualTo("n1");
        var other = id();
        legacyWorkspace(other);
        assertThat(get("/studio?envId=" + other).path("targets")).isEmpty();
        remove("/policies/" + policy);
        assertThat(listing().path("targets")).isEmpty();
        assertThat(listing().path("rules")).isEmpty();
    }

    /** 验证 /targets/{id}/recapture 原子替换指纹与快照、支持幂等重放，并拒绝过期 revision、参数变更重用幂等键与缺失标注。 */
    @Test
    void recaptureReplacesFingerprintAndSnapshotAndRejectsStaleRevisions() throws Exception {
        var data = capture(".new").put("revision", 1);
        data.withObject("/snapshot")
                .put("html", "<a data-ra-id='x'>移除</a>")
                .putArray("expected")
                .add("x");
        var path = "/targets/" + target + "/recapture";
        String request = id();
        var saved = send("POST", path, data, request, 200);
        assertThat(saved.path("revision").asInt()).isEqualTo(2);
        assertThat(saved.has("snapshot")).isFalse();
        assertThat(saved.has("appearance")).isFalse();
        assertThat(saved.has("health")).isFalse();
        assertThat(yes(send("POST", path, data, request, 200), "duplicate")).isTrue();
        send("POST", path, data, id(), 409);
        send("POST", path, data.deepCopy().put("revision", 2), request, 409);

        var bad = capture(".bad").put("revision", 2);
        bad.withArray("/snapshot/expected").removeAll().add("missing");
        send("POST", path, bad, id(), 422);
        var current = details();
        assertThat(current.at("/fingerprint/target/css/0").asText()).isEqualTo(".new");
        assertThat(current.at("/snapshot/expected/0").asText()).isEqualTo("x");
        assertThat(current.path("revision").asInt()).isEqualTo(2);
    }

    /** 验证修改 URL 规则正则会自动推进下属目标的 revision 以使旧草稿失效，且删除规则级联删除下属目标。 */
    @Test
    void changedPatternAdvancesTargetRevisionAndDeletesStillCascade() throws Exception {
        patch("/rules/" + rule, obj().put("pattern", "^https://shop[.]test/.*$"));
        assertThat(details().path("revision").asInt()).isEqualTo(2);
        send("POST", "/targets/" + target + "/recapture", capture(".stale").put("revision", 1), id(), 409);
        remove("/rules/" + rule);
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

    /** 验证 layoutGroup 的整行、整列及行列交叉定位保存，以及越界/小数坐标的 422 拒绝。 */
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

    /** 验证指定卡位 cells 与取前 N 项 take 的快照命中数量交叉一致性校验以及冲突/重复卡位拒绝。 */
    @Test
    void requiresExactSnapshotCountsForCellSetsAndFirstMatches() throws Exception {
        var data = layoutCapture();
        var target = data.withObject("/fingerprint/target");
        var group = data.withObject("/fingerprint/target/layoutGroup");
        var cells = group.putArray("cells");
        cells.addObject().put("row", 1).put("column", 1);
        cells.addObject().put("row", 1).put("column", 3);
        send("POST", "/targets", data, id(), 422);
        var expected = data.withArray("/snapshot/expected");
        expected.removeAll().add("n1").add("n3");
        assertThat(post("/targets", data).at("/fingerprint/target/layoutGroup/cells"))
                .isEqualTo(cells);
        group.put("row", 1);
        send("POST", "/targets", data, id(), 422);
        group.remove("row");
        cells.addObject().put("row", 1).put("column", 1);
        send("POST", "/targets", data, id(), 422);

        target.remove("layoutGroup");
        target.put("take", 3);
        send("POST", "/targets", data, id(), 422);
        target.put("take", 2);
        assertThat(post("/targets", data).at("/fingerprint/target/take").intValue())
                .isEqualTo(2);
        data.withObject("/fingerprint").remove("region");
        send("POST", "/targets", data, id(), 422);
    }

    /** 验证 layoutGroup 网格尺寸、方向、锚点选择器、基数与限定区域等边界规则。 */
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

    /** 验证悬浮面板 popup 的 idref / container 两种关联约束以及无界/多基数规则拒绝。 */
    @Test
    void savesAReferencedPopupAndRejectsUnboundedPopupRules() throws Exception {
        var data = capture("#upload-panel");
        var fp = data.withObject("/fingerprint");
        fp.putObject("region").put("css", "#upload-panel").put("cardinality", "one");
        var target = fp.withObject("/target");
        var popup = target.putObject("popup").put("triggerCss", "#upload").put("relation", "idref");
        assertThat(post("/targets", data).at("/fingerprint/target/popup")).isEqualTo(popup);

        popup.put("containerCss", ".upload");
        send("POST", "/targets", data, id(), 422);
        popup.put("relation", "container");
        assertThat(post("/targets", data).at("/fingerprint/target/popup")).isEqualTo(popup);
        popup.remove("containerCss");
        send("POST", "/targets", data, id(), 422);

        popup.put("relation", "idref");
        target.put("cardinality", "many");
        send("POST", "/targets", data, id(), 422);
        target.put("cardinality", "one");
        fp.remove("region");
        send("POST", "/targets", data, id(), 422);
    }

    /** 验证空快照预期、未知遮罩方式、非法正则、非法 position 序号以及 condition.and 数量与嵌套限制。 */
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

    /** 验证 /analyze 仅允许 operation=configure 并纯代理转发，不产生任何数据库目标或版本变更。 */
    @Test
    void analyzeOnlyForwardsConfigurationWithoutSavingACapture() throws Exception {
        var draft = obj().put("operation", "configure").put("intent", "屏蔽删除按钮");
        draft.putArray("elements").addObject().put("id", "n1");
        var result = post("/analyze", draft);
        assertThat(result.path("confidence").asInt()).isEqualTo(83);
        assertThat(analyzed).isEqualTo(draft);
        for (var operation : new String[] {"capture", "repair", "test"}) {
            send("POST", "/analyze", draft.deepCopy().put("operation", operation), id(), 422);
        }
        assertThat(analyzed).isEqualTo(draft);
        assertThat(details().path("revision").asInt()).isOne();
        assertThat(listing().path("targets")).hasSize(1);
    }

    /** 验证超过 2 MiB 的大截图可正常存入详情快照表，同时 /studio 列表依然严格隔离不返回任何 data:image。 */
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

    /** 验证 HttpBoundary 仅放行本机回环与 RA_ALLOWED_HOSTS 白名单主机，其余主机一律返回 403。 */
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

    /** 验证 HttpBoundary 阻断携带浏览器 Origin 头的跨站请求（403），并校验 OpenAPI 文档仅暴露当前有效业务路由。 */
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
        assertThat(openapi.has("/api/v1/workspace")).isTrue();
        assertThat(openapi.has("/api/v1/targets/{id}/recapture")).isTrue();
        for (var path : new String[] {
            "/runs",
            "/schedules",
            "/environments",
            "/observations",
            "/todos/{id}",
            "/cases",
            "/reports",
            "/targets/{id}/repair",
            "/targets/{id}/sample"
        }) assertThat(openapi.has("/api/v1" + path)).isFalse();
    }

    /** 验证 CSS-First v2（css-v1）批量保存（/captures）在多命中快照与可选 textFilter 下完整落库、读取详情与重捕。 */
    @Test
    void cssV1CaptureSavesAndListsCleanly() throws Exception {
        var batch = parse(
                """
                {
                  "envId": "%s",
                  "policyId": "%s",
                  "ruleName": "www.bilibili.com",
                  "pattern": "^https://www\\\\.bilibili\\\\.com/$",
                  "scope": "current",
                  "targets": [
                    {
                      "name": "轮播图右侧六个视频卡片",
                      "mask": "overlay",
                      "url": "https://www.bilibili.com/",
                      "fingerprint": {
                        "schemaVersion": 2,
                        "enginePolicy": "css-v1",
                        "intent": "轮播图右侧六个视频卡片",
                        "scope": { "origin": "https://www.bilibili.com", "pathPrefix": "/", "roots": [] },
                        "selector": ".container.is-version8 > .feed-card:nth-of-type(n+2):nth-of-type(-n+7)"
                      },
                      "snapshot": {
                        "html": "<div data-ra-id='1'><div data-ra-id='2'>A</div><div data-ra-id='3'>B</div><div data-ra-id='4'>C</div><div data-ra-id='5'>D</div><div data-ra-id='6'>E</div><div data-ra-id='7'>F</div></div>",
                        "expected": ["2","3","4","5","6","7"],
                        "count": 7,
                        "truncated": false,
                        "localRoot": false,
                        "url": "https://www.bilibili.com/",
                        "rect": { "x": 100, "y": 200, "width": 240, "height": 180 },
                        "sdkVersion": "0.3.0",
                        "viewport": "data:image/jpeg;base64,YWJj",
                        "crop": "data:image/jpeg;base64,Zm9v"
                      }
                    }
                  ]
                }
                """
                        .formatted(env, policy));
        var saved = post("/captures", batch);
        assertThat(saved.path("targets")).hasSize(1);
        var savedId = key(saved.path("targets").get(0), "id");
        var detail = get("/targets/" + savedId);
        assertThat(detail.at("/fingerprint/schemaVersion").asInt()).isEqualTo(2);
        assertThat(detail.at("/fingerprint/enginePolicy").asText()).isEqualTo("css-v1");
        assertThat(detail.at("/fingerprint/selector").asText())
                .isEqualTo(".container.is-version8 > .feed-card:nth-of-type(n+2):nth-of-type(-n+7)");
        assertThat(detail.at("/snapshot/expected")).hasSize(6);
    }
}
