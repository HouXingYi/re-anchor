package io.reanchor.server.policy.domain;

import static io.reanchor.server.common.exception.Problem.require;
import static io.reanchor.server.common.json.Json.text;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.util.HashSet;
import java.util.List;
import java.util.regex.Pattern;

/**
 * 【领域校验层 / Domain】页面惰性快照（Inert Snapshot）结构与标注一致性校验器。
 *
 * <p>设计原则：
 * 浏览器扩展在捕获目标时会把当前 DOM 序列化为无脚本的惰性 HTML，并为每个元素打上 {@code data-ra-id="..."} 标注，
 * 同时把被用户高亮确认的目标标识写入 {@code snapshot.expected} 数组。
 * 服务端<strong>绝不在后端执行 CSS 选择器匹配</strong>，而是通过轻量正则扫描 {@code data-ra-id}，
 * 验证 {@code expected} 里的每一个目标标注都在快照 HTML 中真实存在且无重复，并校验可选截图的 Data URL 格式。
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：{@code TargetAssets.validateCapture}；</li>
 *   <li>下游依赖：无外部依赖，校验失败统一抛出 422 {@code Problem}。</li>
 * </ul>
 */
public final class Snapshot {
    /** 匹配惰性快照 HTML 中的 {@code data-ra-id="..."} 或 {@code data-ra-id='...'} 属性标注。 */
    private static final Pattern KEY = Pattern.compile("\\sdata-ra-id=[\"']([a-zA-Z0-9_.:-]{1,96})[\"']");

    private Snapshot() {}

    /**
     * 校验整份页面快照对象：
     * <ol>
     *   <li>快照来源 {@code url} 必须为合法的 HTTP/HTTPS 地址；</li>
     *   <li>{@code html} 必填且不超过 12 MiB；</li>
     *   <li>{@code expected} 必须非空，且其中每一项都在 {@code html} 的 {@code data-ra-id} 集合中精确出现（不可缺失、不可重复）；</li>
     *   <li>可选的整屏截图 {@code viewport} 与裁剪图 {@code crop} 若存在，必须是 JPEG 或 PNG Base64 Data URL（每张不超过 12 MiB）。</li>
     * </ol>
     */
    public static void validate(JsonNode snapshot) {
        httpUrl(snapshot);
        String html = text(snapshot, "html", 12 * 1024 * 1024);
        JsonNode expected = snapshot.path("expected");
        require(!expected.isEmpty(), "请先高亮确认目标，快照中未找到预期元素");
        labels(html, expected);
        for (String field : List.of("viewport", "crop")) {
            if (!snapshot.hasNonNull(field)) continue;
            String image = text(snapshot, field, 12 * 1024 * 1024);
            require(
                    image.startsWith("data:image/jpeg;base64,") || image.startsWith("data:image/png;base64,"),
                    "截图格式应为 JPEG 或 PNG");
        }
    }

    /**
     * 核对 {@code expected} 数组中的目标 ID 是否全部存在于 {@code html} 的 {@code data-ra-id} 属性中且互不重复。
     * 巧用 {@code available.remove(id)}：若元素不存在或已被消费过（重复提交），{@code remove} 返回 {@code false} 即立刻报错。
     */
    private static void labels(String html, JsonNode expected) {
        require(expected.isArray(), "快照标注必须是列表");
        if (expected.isEmpty()) return;
        var available = new HashSet<String>();
        var keys = KEY.matcher(html);
        while (keys.find()) available.add(keys.group(1));
        for (JsonNode key : expected) require(key.isTextual() && available.remove(key.asText()), "快照目标标识重复或不存在");
    }

    /** 校验对象中的 {@code url} 字段为合法的 HTTP 或 HTTPS 地址（具备合法的协议头与主机权威段）。 */
    public static void httpUrl(JsonNode data) {
        var uri = URI.create(text(data, "url", 8192));
        require(
                ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))
                        && uri.getRawAuthority() != null,
                "页面地址须为 HTTP 或 HTTPS");
    }
}
