package io.reanchor.server.infra;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.text.Normalizer;
import java.time.Duration;
import java.util.Locale;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/** A nickname selects a shared workspace. Knowledge of a nickname is sufficient to enter it. */
@RestController
@RequestMapping("/api/v1")
public class AccountApi {
    private static final SecureRandom RANDOM = new SecureRandom();
    private final Store db;
    private final Sessions sessions;

    public AccountApi(Store db, Sessions sessions) {
        this.db = db;
        this.sessions = sessions;
    }

    @PostMapping("/login")
    @Transactional
    public ObjectNode login(@RequestBody ObjectNode data) {
        require(data.path("name").isTextual() && data.path("name").asText().length() <= 256, "请输入昵称");
        String name = Normalizer.normalize(data.path("name").asText(), Normalizer.Form.NFKC)
                .replaceAll("^[\\s\\p{Z}\\uFEFF]+|[\\s\\p{Z}\\uFEFF]+$", "");
        require(
                name.codePointCount(0, name.length()) <= 32
                        && !name.matches("[\\p{Cf}\\p{Z}]*")
                        && name.codePoints().noneMatch(c -> switch (Character.getType(c)) {
                            case Character.CONTROL,
                                    Character.SURROGATE,
                                    Character.LINE_SEPARATOR,
                                    Character.PARAGRAPH_SEPARATOR -> true;
                            default -> false;
                        }),
                "昵称需为 1 至 32 个字符，不能包含控制字符");
        byte[] nameKey = bytes(name.toLowerCase(Locale.ROOT));
        // Only registration needs a shared lock. Existing account writes lock their own row.
        db.lockWrites();
        var user = db.maybe("select id,name from app_user where name_key=?", nameKey)
                .orElseGet(() -> {
                    var userId = id();
                    db.write("insert into app_user(id,name,name_key) values(?,?,?)", userId, name, nameKey);
                    BookmarkApi.seed(db, userId);
                    return obj().put("id", userId).put("name", name);
                });
        byte[] nonce = new byte[32];
        RANDOM.nextBytes(nonce);
        String token = hex(nonce);
        db.write("delete from login_session where expires_at<=?", db.now());
        db.write(
                "insert into login_session(token_hash,owner_id,expires_at) values(?,?,?)",
                hash(bytes(token)),
                key(user, "id"),
                Timestamp.from(db.instant().plus(Duration.ofDays(30))));
        return user.put("token", token);
    }

    @GetMapping("/me")
    public ObjectNode me() {
        return sessions.current();
    }

    @PostMapping("/logout")
    public ObjectNode logout() {
        sessions.logout();
        return obj().put("ok", true);
    }
}
