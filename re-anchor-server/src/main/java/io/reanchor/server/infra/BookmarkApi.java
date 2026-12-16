package io.reanchor.server.infra;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.net.URI;
import java.util.Locale;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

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

    static void seed(Store db, String owner) {
        insert(db, owner, "starter-bilibili", "B 站 · 科普视频", "https://www.bilibili.com/video/BV1VKVK66E8K/");
    }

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
        int current = Math.min(page, Math.max(1, (total + size - 1) / size));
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

    @GetMapping("/matches/{hash}")
    public ObjectNode match(@PathVariable String hash) {
        var owner = sessions.owner();
        var result = obj().putNull("bookmark");
        db.maybe(BY_URL, owner, unhex(hash)).ifPresent(bookmark -> result.set("bookmark", bookmark));
        return result;
    }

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

    @PatchMapping("/{id}")
    public ObjectNode update(@PathVariable String id, @RequestBody ObjectNode input) {
        var owner = sessions.owner();
        identifier(id);
        var url = url(input);
        var name = name(input);
        return commands.run("bookmark.update", input, () -> {
            db.one(BY_ID, owner, id);
            var hash = hash(bytes(url));
            var existing = db.maybe(BY_URL, owner, hash);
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

    @DeleteMapping("/{id}")
    public ObjectNode remove(@PathVariable String id) {
        var owner = sessions.owner();
        return commands.run("bookmark.remove", obj().put("id", identifier(id)), () -> {
            if (db.write("delete from bookmark where owner_id=? and id=?", owner, id) == 0) throw missing();
            return obj().put("ok", true);
        });
    }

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

    private static String name(ObjectNode input) {
        var name = text(input, "name", 160).strip();
        require(!name.codePoints().anyMatch(Character::isISOControl), "收藏名称不能包含控制字符");
        return name;
    }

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
