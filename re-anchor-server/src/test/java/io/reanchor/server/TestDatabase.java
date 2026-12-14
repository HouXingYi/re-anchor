package io.reanchor.server;

import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.test.context.DynamicPropertyRegistry;

/** Test settings have higher priority than the desktop's SPRING_DATASOURCE_* environment. */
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
        // The application defaults provide the MySQL JSON and binary-collation column definitions.
    }

    private static void registerConnection(
            DynamicPropertyRegistry registry, String url, String username, String password) {
        registry.add("spring.datasource.url", () -> url);
        registry.add("spring.datasource.username", () -> username);
        registry.add("spring.datasource.password", () -> password);
        registry.add("reanchor.snapshot-dir", () -> "./target/test-snapshots");
    }
}
