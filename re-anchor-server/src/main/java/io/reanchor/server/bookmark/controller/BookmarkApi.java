package io.reanchor.server.bookmark.controller;

import static io.reanchor.server.common.exception.Problem.*;
import static io.reanchor.server.common.json.Json.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import io.reanchor.server.common.web.Sessions;
import io.reanchor.server.persistence.Commands;
import io.reanchor.server.persistence.Store;
import java.net.URI;
import java.util.Locale;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/**
 * 【Controller 接口层 / 网址收藏夹】管理当前登录账号私有的常用网页书签（分页搜索、哈希精准匹配与 CRUD）。
 *
 * <p>核心数据库工程设计亮点：
 * <ol>
 *   <li><strong>定长哈希唯一索引（{@code url_hash BINARY(32)}）</strong>：
 *       网页 URL 最长可达 8192 字符（{@code TEXT} 列），在 MySQL 中不能直接对超长 TEXT 建全字段唯一索引。
 *       因此落库时同步存储 URL 的 SHA-256 哈希列，配合联合唯一约束 {@code UNIQUE(owner_id, url_hash)}
 *       既能毫秒级精准查重，也支持客户端直接凭哈希调用 {@code GET /matches/{hash}} 判断当前浏览页是否已收藏；</li>
 *   <li><strong>严格账号隔离</strong>：所有 SQL 条件都强制拼接 {@code owner_id = sessions.owner()}，
 *       跨账号操作他人书签 ID 会自然返回 404；</li>
 *   <li><strong>写操作全部纳入 {@link Commands#run}</strong>：获得账号级行锁与幂等保护。</li>
 * </ol>
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：Electron 书签栏界面、{@code AccountApi.login}（新用户注册时调用 {@link #seed} 写入初始示例书签）；</li>
 *   <li>下游依赖：{@link Store}、{@link Sessions}、{@link Commands}。</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/v1/bookmarks")
public class BookmarkApi {
    private static final String FIELDS = "id,name,url,created_at";
    private static final String BY_ID = "select " + FIELDS + " from bookmark where owner_id=? and id=?";
    private static final String BY_URL = "select " + FIELDS + " from bookmark where owner_id=? and url_hash=?";
    private final Store db;
    private final Sessions sessions;
    private final Commands commands;

    public BookmarkApi(Store db, Sessions sessions, Commands commands) {
        this.db = db;
        this.sessions = sessions;
        this.commands = commands;
    }

    /** 为新注册账号写入一条内置示例书签（须在账号创建事务内调用）。 */
    public static void seed(Store db, String owner) {
        insert(db, owner, "starter-bilibili", "B 站 · 科普视频", "https://www.bilibili.com/video/BV1VKVK66E8K/");
    }

    /**
     * 分页与关键词检索当前用户的书签列表。
     *
     * <p>关键细节说明：
     * <ul>
     *   <li>{@code @Transactional(readOnly = true)}：保证 {@code COUNT(*)} 与 {@code SELECT ... LIMIT/OFFSET}
     *       运行在同一只读事务快照下，避免翻页统计与列表数据撕裂，同时让数据库驱动可应用只读优化；</li>
     *   <li><strong>防 LIKE 通配符注入</strong>：对检索词中的转义符 {@code !} 以及 SQL 通配符 {@code %}、{@code _}
     *       做显式转义并配合 {@code ESCAPE '!'}，确保用户输入 {@code 100%} 时按字面量匹配而非全表通配；</li>
     *   <li><strong>页码越界夹紧</strong>：当请求的 {@code page} 超过总页数（例如删除末页最后一条后）时，
     *       自动回退到合法最后一页 {@code current}，并返回实际生效的页码。</li>
     * </ul>
     */
    @GetMapping
    @Transactional(readOnly = true)
    public ObjectNode list(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "8") int size,
            @RequestParam(defaultValue = "recent") String sort,
            @RequestParam(defaultValue = "") String q) {
        require(page >= 1 && size >= 1 && size <= 50 && q.length() <= 160, "收藏分页或检索参数无效");
        require(sort.equals("recent") || sort.equals("name"), "收藏排序无效");
        var owner = sessions.owner();
        // 先转义转义符本身 '!'，再转义 '%' 和 '_'，防止用户输入被误解为 SQL LIKE 通配符
        String term = "%"
                + q.strip()
                        .toLowerCase(Locale.ROOT)
                        .replace("!", "!!")
                        .replace("%", "!%")
                        .replace("_", "!_") + "%";
        String filter =
                " from bookmark where owner_id=? and (lower(name) like ? escape '!' or lower(url) like ? escape '!')";
        int total = db.one("select count(*) as total" + filter, owner, term, term)
                .path("total")
                .asInt();
        // 计算合法页码范围 [1, maxPage]，避免超页请求返回空数组导致前端分页器错位
        int current = Math.min(page, Math.max(1, (total + size - 1) / size));
        // 排序列名严格由白名单分支拼接（不接受用户输入），并在末位加 id 保证相同时间戳/名称下的排序稳定性
        String order = sort.equals("name") ? "lower(name),id" : "created_at desc,id desc";
        var items = db.list(
                "select " + FIELDS + filter + " order by " + order + " limit ? offset ?",
                owner,
                term,
                term,
                size,
                (current - 1) * size);
        var result = obj().put("page", current).put("size", size).put("total", total);
        result.set("items", items);
        return result;
    }

    /**
     * 按 URL 的 SHA-256 十六进制哈希精准匹配单条书签，未收藏时返回 {@code {"bookmark": null}}。
     * 用于浏览器地址栏切换时轻量高亮“已收藏”星标，无需传输完整长 URL。
     */
    @GetMapping("/matches/{hash}")
    public ObjectNode match(@PathVariable String hash) {
        var owner = sessions.owner();
        var result = obj().putNull("bookmark");
        db.maybe(BY_URL, owner, unhex(hash)).ifPresent(bookmark -> result.set("bookmark", bookmark));
        return result;
    }

    /**
     * 新增书签（幂等且按 URL 自然去重）：
     * 若当前账号下已存在相同 URL，直接返回既有记录而非报错，保证前端“一键收藏”体验顺滑。
     */
    @PostMapping
    public ObjectNode create(@RequestBody ObjectNode input) {
        var owner = sessions.owner();
        var url = url(input);
        var name = name(input);
        return commands.run("bookmark.create", input, () -> db.maybe(BY_URL, owner, hash(bytes(url)))
                .orElseGet(() -> {
                    var id = id();
                    insert(db, owner, id, name, url);
                    return db.one(BY_ID, owner, id);
                }));
    }

    /**
     * 修改指定书签的名称与 URL。
     * 校验目标书签确实属于当前用户，且修改后的新 URL 不与当前用户其他书签冲突（冲突抛 {@code 409 BOOKMARK_EXISTS}）。
     */
    @PatchMapping("/{id}")
    public ObjectNode update(@PathVariable String id, @RequestBody ObjectNode input) {
        var owner = sessions.owner();
        identifier(id);
        var url = url(input);
        var name = name(input);
        return commands.run("bookmark.update", input, () -> {
            // 先确认该书签存在且归属当前用户，否则抛出 404
            db.one(BY_ID, owner, id);
            var hash = hash(bytes(url));
            var existing = db.maybe(BY_URL, owner, hash);
            // 允许保持原 URL 不变（仅改名），但禁止改成另一条已有书签的 URL
            check(existing.isEmpty() || id.equals(existing.get().path("id").asText()), "BOOKMARK_EXISTS", "这个网址已经收藏");
            db.write(
                    "update bookmark set name=?,url=?,url_hash=? where owner_id=? and id=?",
                    name,
                    url,
                    hash,
                    owner,
                    id);
            return db.one(BY_ID, owner, id);
        });
    }

    /** 删除当前用户拥有的指定书签；若记录不存在或属于他人，受影响行数为 0，抛出 404。 */
    @DeleteMapping("/{id}")
    public ObjectNode remove(@PathVariable String id) {
        var owner = sessions.owner();
        return commands.run("bookmark.remove", obj().put("id", identifier(id)), () -> {
            if (db.write("delete from bookmark where owner_id=? and id=?", owner, id) == 0) throw missing();
            return obj().put("ok", true);
        });
    }

    /** 底层插入封装，同时计算并存储 {@code url_hash} 与当前 UTC 创建时间。 */
    private static void insert(Store db, String owner, String id, String name, String url) {
        db.write(
                "insert into bookmark(owner_id,id,name,url,url_hash,created_at) values(?,?,?,?,?,?)",
                owner,
                id,
                name,
                url,
                hash(bytes(url)),
                db.now());
    }

    /** 提取并校验书签名称（1~160 字符，裁剪首尾空白，禁止 ISO 控制字符）。 */
    private static String name(ObjectNode input) {
        var name = text(input, "name", 160).strip();
        require(!name.codePoints().anyMatch(Character::isISOControl), "收藏名称不能包含控制字符");
        return name;
    }

    /**
     * 提取并校验书签 URL：
     * 仅允许 {@code http}/{@code https} 协议、必须有合法主机名，且禁止 URL 中嵌入 {@code user:pass@} 登录凭据
     * （防止明文账号密码意外持久化到数据库或暴露在前端列表中）。
     */
    private static String url(ObjectNode input) {
        var value = text(input, "url", 8192);
        try {
            var uri = URI.create(value);
            require(
                    ("http".equals(uri.getScheme()) || "https".equals(uri.getScheme()))
                            && uri.getHost() != null
                            && uri.getRawUserInfo() == null,
                    "仅支持不含登录凭据的 HTTP 或 HTTPS 网址");
            return value;
        } catch (IllegalArgumentException e) {
            throw new Problem(422, "INVALID_INPUT", "网页地址无效");
        }
    }
}
