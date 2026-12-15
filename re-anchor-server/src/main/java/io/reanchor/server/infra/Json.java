package io.reanchor.server.infra;

import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;
import org.erdtman.jcs.JsonCanonicalizer;

public final class Json {
    private static final ObjectMapper MAPPER = new ObjectMapper().findAndRegisterModules();
    private static final Pattern IDENTIFIER = Pattern.compile("[A-Za-z0-9_:.-]{1,96}");
    private static final Pattern PRIVATE = Pattern.compile(
            "password|passwd|cookie|cookies|authorization|accessToken|refreshToken|localStorage|sessionStorage|apiKey|secret|rawHtml|outerHTML|innerHTML|javascript|script|eval|documentBody|pageSource",
            Pattern.CASE_INSENSITIVE);

    private Json() {}

    public static String id() {
        return UUID.randomUUID().toString();
    }

    public static ObjectNode obj() {
        return MAPPER.createObjectNode();
    }

    public static ArrayNode array() {
        return MAPPER.createArrayNode();
    }

    public static JsonNode parse(String raw) {
        try {
            return MAPPER.readTree(raw);
        } catch (Exception e) {
            throw new IllegalStateException("Persisted JSON is invalid", e);
        }
    }

    public static String text(JsonNode n, String field, int max) {
        JsonNode v = n.path(field);
        require(v.isTextual() && !v.asText().isBlank() && v.asText().length() <= max, field + " 缺失或过长");
        return v.asText();
    }

    public static String identifier(String value) {
        require(value != null && IDENTIFIER.matcher(value).matches(), "标识格式不正确");
        return value;
    }

    public static String key(JsonNode node, String name) {
        return identifier(text(node, name, 96));
    }

    public static int number(JsonNode n, String field, int min, int max) {
        JsonNode v = n.path(field);
        require(v.isIntegralNumber() && v.canConvertToInt() && v.asInt() >= min && v.asInt() <= max, field + " 不是有效整数");
        return v.asInt();
    }

    public static boolean yes(JsonNode n, String field) {
        return n.path(field).isBoolean() && n.path(field).asBoolean();
    }

    public static ObjectNode only(JsonNode node, String... fields) {
        ObjectNode out = obj();
        for (String field : fields) if (node.has(field)) out.set(field, node.get(field));
        return out;
    }

    public static ObjectNode merge(ObjectNode base, JsonNode changes) {
        require(changes.isObject(), "需要 JSON 对象");
        return base.setAll((ObjectNode) changes);
    }

    public static byte[] canonical(JsonNode object) {
        try {
            return new JsonCanonicalizer(object.toString()).getEncodedUTF8();
        } catch (Exception e) {
            throw new Problem(422, "INVALID_INPUT", "无法规范化 JSON");
        }
    }

    public static byte[] sha(JsonNode object) {
        return hash(canonical(object));
    }

    public static byte[] hash(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    public static String hex(byte[] value) {
        return HexFormat.of().formatHex(value);
    }

    public static byte[] unhex(String value) {
        require(value.matches("[a-f0-9]{64}"), "摘要应为 SHA-256");
        return HexFormat.of().parseHex(value);
    }

    public static byte[] bytes(String value) {
        return value.getBytes(StandardCharsets.UTF_8);
    }

    /** Bound nested data and reject active code or credential fields, preserving image data URLs. */
    public static void inspect(JsonNode node, int depth) {
        require(depth <= 90 && node.size() <= 65536, "数据层级或集合过大");
        if (node.isObject())
            node.properties().forEach(e -> {
                require(!PRIVATE.matcher(e.getKey()).matches(), "请移除凭据、原始页面和脚本字段");
                inspect(e.getValue(), depth + 1);
            });
        else if (node.isArray()) node.forEach(item -> inspect(item, depth + 1));
        else if (node.isTextual()) {
            String s = node.textValue().stripLeading();
            if (s.startsWith("data:image/")) return;
            s = s.toLowerCase(Locale.ROOT);
            require(
                    !s.startsWith("javascript:")
                            && !s.startsWith("data:text/html")
                            && !s.contains("<script")
                            && !s.startsWith("bearer "),
                    "不允许可执行内容或凭据");
        } else if (node.isNumber()) {
            require(Double.isFinite(node.doubleValue()), "不支持非有限数值");
        }
    }
}
