package io.reanchor.server;

import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.test.context.DynamicPropertyRegistry;

/**
 * 【测试基础设施】为 Spring Boot 集成测试动态注入隔离数据库配置（优先级高于环境变量 {@code SPRING_DATASOURCE_*}）。
 *
 * <p>双模式支持：
 * <ul>
 *   <li><strong>默认 H2 内存模式</strong>：当未设置 {@code ra.test.url} / {@code RA_TEST_URL} 时，自动使用 MySQL 兼容模式的内存 H2，
 *       并覆盖 Flyway 占位符，使本地执行 {@code mvn test} 零依赖秒级通过；</li>
 *   <li><strong>独立 MySQL 模式</strong>：在 CI 或完整校验（{@code pnpm check:server}）传入独立测试 MySQL URL 时，
 *       强制校验目标库名绝不是桌面端生产库 {@code /re_anchor} 且不等于当前 {@code SPRING_DATASOURCE_URL}，防止测试误清本地数据。</li>
 * </ul>
 */
final class TestDatabase {
    private static final String H2_URL = "jdbc:h2:mem:reanchor;MODE=MySQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1";
    private static final String MYSQL_PREFIX = "jdbc:mysql://";

    private TestDatabase() {}

    static void configure(DynamicPropertyRegistry registry) throws IOException {
        String url = System.getProperty("ra.test.url", System.getenv("RA_TEST_URL"));
        if (url == null || url.isBlank()) {
            registerConnection(registry, H2_URL, "sa", "");
            registry.add("spring.flyway.placeholders.jsonType", () -> "VARCHAR(16777216)");
            registry.add("spring.flyway.placeholders.identifierType", () -> "VARCHAR(96)");
            return;
        }
        if (!url.startsWith(MYSQL_PREFIX)) {
            throw new IllegalArgumentException("ra.test.url must point to an isolated MySQL database");
        }
        // 安全防呆：严格拒绝连接桌面端主库 /re_anchor 或复用宿主环境中的 SPRING_DATASOURCE_URL
        var database = URI.create(url.substring("jdbc:".length())).getPath();
        if (database == null
                || database.length() <= 1
                || database.equalsIgnoreCase("/re_anchor")
                || url.equals(System.getenv("SPRING_DATASOURCE_URL"))) {
            throw new IllegalArgumentException("Tests require their own database. Refusing the desktop database.");
        }
        var username = System.getProperty("ra.test.username", System.getenv("RA_TEST_USERNAME"));
        if (username == null || username.isBlank()) throw new IllegalArgumentException("Set ra.test.username");
        var file = System.getProperty("ra.test.passwordFile", System.getenv("RA_TEST_PASSWORD_FILE"));
        var password = file == null || file.isBlank()
                ? System.getenv("RA_TEST_PASSWORD")
                : Files.readString(Path.of(file)).stripTrailing();
        if (password == null) throw new IllegalArgumentException("Set ra.test.passwordFile or RA_TEST_PASSWORD");
        registerConnection(registry, url, username, password);
        // MySQL 模式下直接沿用 application.yml 中的默认 JSON 列与 ascii_bin 排序规则占位符
    }

    private static void registerConnection(
            DynamicPropertyRegistry registry, String url, String username, String password) {
        registry.add("spring.datasource.url", () -> url);
        registry.add("spring.datasource.username", () -> username);
        registry.add("spring.datasource.password", () -> password);
    }
}
