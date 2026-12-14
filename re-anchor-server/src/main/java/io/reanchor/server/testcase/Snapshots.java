package io.reanchor.server.testcase;

import static io.reanchor.server.infra.Json.canonical;
import static io.reanchor.server.infra.Json.hash;
import static io.reanchor.server.infra.Json.hex;
import static io.reanchor.server.infra.Json.only;
import static io.reanchor.server.infra.Json.parse;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Json.unhex;
import static io.reanchor.server.infra.Json.yes;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import io.reanchor.server.infra.Problem;
import io.reanchor.server.infra.Store;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Arrays;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

@Component
public class Snapshots {
    private static final Set<String> FORBIDDEN = Set.of(
            "script",
            "link",
            "base",
            "style",
            "iframe",
            "frame",
            "object",
            "embed",
            "template",
            "meta",
            "noscript",
            "canvas",
            "audio",
            "video",
            "source",
            "svg",
            "math",
            "textarea");
    private static final Pattern ATTRIBUTE = Pattern.compile(
            "(id|class|role|type|disabled|hidden|aria-(label|disabled|busy|expanded|selected|hidden|rowcount)|data-(act|action|op|testid|test|item|order|package|key|row|id|empty|sku|command))");
    private final Store db;
    private final Path root;

    public Snapshots(Store db, @Value("${reanchor.snapshot-dir}") String directory) throws IOException {
        this.db = db;
        this.root = Path.of(directory).toAbsolutePath().normalize();
        Files.createDirectories(root);
    }

    @EventListener(ApplicationReadyEvent.class)
    public void checkReferences() {
        for (var item : db.rows("select digest from snapshot_blob")) {
            String digest = item.get("digest").asText();
            String state = read(digest).isPresent() ? "READY" : "MISSING";
            db.write("update snapshot_blob set state=? where digest=?", state, unhex(digest));
        }
    }

    private int validate(JsonNode node, int depth) {
        require(
                depth <= 40 && node.isObject() && node.equals(only(node, "tag", "attrs", "children", "text")),
                "快照必须使用静态树结构");
        String tag = text(node, "tag", 64);
        require(tag.matches("[a-z][a-z0-9-]*") && !FORBIDDEN.contains(tag), "快照包含不支持的节点");
        require(node.path("attrs").isObject() && node.path("children").isArray(), "快照节点不完整");
        if (node.has("text")) {
            require(
                    node.get("text").isTextual()
                            && node.get("text").asText().length() <= 2048
                            && !Set.of("input", "option", "select").contains(tag),
                    "快照不接受输入内容");
        }
        node.get("attrs").properties().forEach(e -> {
            String val = e.getValue().asText();
            require(
                    ATTRIBUTE.matcher(e.getKey()).matches()
                            && e.getValue().isTextual()
                            && val.length() <= 160
                            && !val.matches("(?is).*(https?:|javascript:|data:|[<>]).*"),
                    "快照含未许可的属性");
        });
        int count = 1;
        for (var child : node.get("children")) {
            count += validate(child, depth + 1);
            require(count <= 2000, "快照节点过多");
        }
        return count;
    }

    public byte[] save(JsonNode snapshot) {
        require(!yes(snapshot, "truncated"), "快照被截断，请缩小采样范围");
        JsonNode tree = snapshot.hasNonNull("tree") ? snapshot.get("tree") : snapshot;
        validate(tree, 0);
        byte[] data = canonical(tree);
        require(data.length <= 524288, "快照超过 512 KiB");
        byte[] digest = hash(data);
        String name = hex(digest) + ".json";
        try {
            var tmp = Files.createTempFile(root, "blob-", ".tmp");
            try {
                Files.write(tmp, data);
                if (!Arrays.equals(hash(Files.readAllBytes(tmp)), digest)) throw new IOException();
                if (read(hex(digest)).isEmpty()) {
                    Files.move(
                            tmp,
                            root.resolve(name),
                            StandardCopyOption.ATOMIC_MOVE,
                            StandardCopyOption.REPLACE_EXISTING);
                }
            } finally {
                Files.deleteIfExists(tmp);
            }
            if (db.maybe("select digest from snapshot_blob where digest=?", digest)
                    .isEmpty())
                db.write(
                        "insert into snapshot_blob(digest,relative_path,byte_size,format_version,state) values(?,?,?,1,'READY')",
                        digest,
                        name,
                        data.length);
            else db.write("update snapshot_blob set state='READY' where digest=?", digest);
            return digest;
        } catch (IOException e) {
            throw new Problem(503, "SNAPSHOT_UNAVAILABLE", "快照目录不可写");
        }
    }

    public Optional<JsonNode> read(String digest) {
        unhex(digest);
        var path = root.resolve(digest + ".json");
        try {
            if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) || Files.size(path) > 524288)
                return Optional.empty();
            byte[] data = Files.readAllBytes(path);
            if (!hex(hash(data)).equals(digest)) return Optional.empty();
            return Optional.of(parse(new String(data, StandardCharsets.UTF_8)));
        } catch (IOException e) {
            return Optional.empty();
        }
    }
}
