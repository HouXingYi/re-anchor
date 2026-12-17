package io.reanchor.server.account.controller;

import static io.reanchor.server.common.exception.Problem.require;
import static io.reanchor.server.common.json.Json.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.bookmark.controller.BookmarkApi;
import io.reanchor.server.common.web.Sessions;
import io.reanchor.server.persistence.Store;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.text.Normalizer;
import java.time.Duration;
import java.util.Locale;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/**
 * 【Controller 接口层 / 账号与会话】负责基于昵称的轻量化登录/注册、查询当前身份及退出登录。
 *
 * <p>产品定位说明：本项目采用“昵称即共享工作区入口”的无密码轻量账号模型——知道同一昵称即可进入同一账号空间，
 * 但每次登录都会签发独立的 256-bit 随机 Bearer Token（30 天有效），多端会话互不干扰、登出互不影响。
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：Electron 客户端（其中 {@code /api/v1/login} 在 {@link Sessions} 鉴权白名单内）；</li>
 *   <li>下游依赖：{@link Store}（读写 {@code app_user} 与 {@code login_session}）、{@link Sessions}（读取当前主体与登出）、
 *       {@link BookmarkApi#seed}（为新注册用户初始化默认示例书签）。</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/v1")
public class AccountApi {
    /** 密码学安全随机数发生器（用于生成不可预测的会话令牌，绝不可使用普通 {@code java.util.Random}）。 */
    private static final SecureRandom RANDOM = new SecureRandom();

    private final Store db;
    private final Sessions sessions;

    public AccountApi(Store db, Sessions sessions) {
        this.db = db;
        this.sessions = sessions;
    }

    /**
     * 使用昵称登录（若昵称尚未注册则自动创建账号并写入默认书签），返回用户信息与明文 Bearer Token。
     *
     * <p>核心并发与数据库设计要点：
     * <ol>
     *   <li><strong>Unicode 规范化与大小写折叠</strong>：先做 NFKC 归一化（将全角 {@code ＡＢｃ} 统一为半角 {@code ABc}）
     *       并裁剪首尾空白与 BOM，再按 Unicode 码点数（{@code codePointCount}，正确处理 Emoji 代理对）校验 1~32 字符；
     *       以小写 UTF-8 字节作为 {@code name_key} 唯一键，确保 {@code "　ＡBc  "} 与 {@code "abc"} 命中同一账号；</li>
     *   <li><strong>为什么这里调用全局单行锁 {@code db.lockWrites()}？</strong>
     *       新昵称首次登录时 {@code app_user} 尚无对应记录，无法用 {@code SELECT ... FOR UPDATE} 锁用户行。
     *       在 {@code @Transactional} 事务内先锁住 {@code policy_write_lock(id=1)}，可将同一昵称的并发注册串行化，
     *       保证最终只创建出一个账号且两边各自获得独立有效的 session token；</li>
     *   <li><strong>会话表仅存哈希</strong>：明文 64 位 hex token 仅在本次响应返回一次，数据库只持久化其 SHA-256 哈希。</li>
     * </ol>
     */
    @PostMapping("/login")
    @Transactional
    public ObjectNode login(@RequestBody ObjectNode data) {
        // 1. 校验原始长度并执行 NFKC 归一化、裁剪首尾空白字符（含全角空格 \p{Z} 与零宽 BOM \uFEFF）
        require(data.path("name").isTextual() && data.path("name").asText().length() <= 256, "请输入昵称");
        String name = Normalizer.normalize(data.path("name").asText(), Normalizer.Form.NFKC)
                .replaceAll("^[\\s\\p{Z}\\uFEFF]+|[\\s\\p{Z}\\uFEFF]+$", "");
        // 2. 按真实 Unicode 字符数限制 <= 32，同时拒绝纯不可见格式符/空白符与任何控制字符、换行符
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

        // 3. 仅在登录/注册临界区使用全局单行写锁，防止并发首次登录重复插入同一 name_key；
        //    已有账号的常规业务写操作在 Commands 中只锁自身 app_user 行，不会竞争此锁。
        db.lockWrites();
        var user = db.maybe("select id,name from app_user where name_key=?", nameKey)
                .orElseGet(() -> {
                    var userId = id();
                    db.write("insert into app_user(id,name,name_key) values(?,?,?)", userId, name, nameKey);
                    BookmarkApi.seed(db, userId);
                    return obj().put("id", userId).put("name", name);
                });

        // 4. 签发 256-bit 随机令牌，顺带惰性清理已过期会话，仅将 token 的 SHA-256 哈希写入 login_session（有效期 30 天）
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

    /** 查询当前登录用户的基本信息（{@code {id, name}}，不包含 token）。 */
    @GetMapping("/me")
    public ObjectNode me() {
        return sessions.current();
    }

    /** 退出当前会话（删除当前 Bearer Token 对应的 {@code login_session} 记录）。 */
    @PostMapping("/logout")
    public ObjectNode logout() {
        sessions.logout();
        return obj().put("ok", true);
    }
}
