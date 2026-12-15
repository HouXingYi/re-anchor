package io.reanchor.server.policy;

import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.util.HashSet;
import java.util.List;
import java.util.regex.Pattern;

/** Validate the keys written by the extension's inert snapshot serializer, never evaluate selectors on the server. */
final class Snapshot {
    private static final Pattern KEY = Pattern.compile("\\sdata-ra-id=[\"']([a-zA-Z0-9_.:-]{1,96})[\"']");

    private Snapshot() {}

    static void validate(JsonNode snapshot, boolean requireLabels) {
        httpUrl(snapshot);
        String html = text(snapshot, "html", 12 * 1024 * 1024);
        JsonNode expected = snapshot.path("expected");
        require(!requireLabels || !expected.isEmpty(), "请先高亮确认目标，快照中未找到预期元素");
        labels(html, expected);
        for (String field : List.of("viewport", "crop")) {
            if (!snapshot.hasNonNull(field)) continue;
            String image = text(snapshot, field, 12 * 1024 * 1024);
            require(
                    image.startsWith("data:image/jpeg;base64,") || image.startsWith("data:image/png;base64,"),
                    "截图格式应为 JPEG 或 PNG");
        }
    }

    static void labels(String html, JsonNode expected) {
        require(expected.isArray(), "快照标注必须是列表");
        if (expected.isEmpty()) return;
        var available = new HashSet<String>();
        var keys = KEY.matcher(html);
        while (keys.find()) available.add(keys.group(1));
        for (JsonNode key : expected) require(key.isTextual() && available.remove(key.asText()), "快照目标标识重复或不存在");
    }

    static void httpUrl(JsonNode data) {
        var uri = URI.create(text(data, "url", 8192));
        require(
                ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))
                        && uri.getRawAuthority() != null,
                "页面地址须为 HTTP 或 HTTPS");
    }
}
