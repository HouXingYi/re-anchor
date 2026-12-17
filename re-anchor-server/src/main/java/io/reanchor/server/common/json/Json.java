package io.reanchor.server.common.json;

import static io.reanchor.server.common.exception.Problem.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;
import org.erdtman.jcs.JsonCanonicalizer;

/**
 * 【通用工具层 / JSON & 加密摘要】全项目共享的 JSON 构建、参数读取、安全审查与哈希工具类。
 *
 * <p>设计背景（供前端工程师对照理解）：
 * 本项目不定义大量冗长的 DTO/POJO 类，而是以 Jackson 的 {@link ObjectNode} / {@link JsonNode}
 * （可类比为 TypeScript 中的动态 JSON 对象树）贯穿 Controller、Service 和 Store，
 * 再由本工具类提供强约束的字段提取（{@link #text}、{@link #number}、{@link #key}）、
 * 规范化哈希（RFC 8785 JCS + SHA-256）以及输入内容安全扫描（{@link #inspect}）。
 *
 * <p>上下游关系：几乎所有业务层、持久化层、Web 边界层都会静态导入本类方法；失败时通过 {@link Problem} 抛出 422。
 */
public final class Json {
    /** 线程安全的全局 Jackson 序列化器（已自动注册 Java Time 等标准模块）。 */
    private static final ObjectMapper MAPPER = new ObjectMapper().findAndRegisterModules();

    /**
     * 业务主键 / 标识符格式白名单：仅允许 1~96 位 ASCII 字母、数字及 {@code _ : . -}，
     * 与数据库列定义 {@code VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin} 严格对齐。
     */
    private static final Pattern IDENTIFIER = Pattern.compile("[A-Za-z0-9_:.-]{1,96}");

    /**
     * 敏感字段名黑名单（不区分大小写）：在持久化写入前拦截可能误带入的凭据、Cookie、原始页面源码或脚本字段。
     */
    private static final Pattern PRIVATE = Pattern.compile(
            "password|passwd|cookie|cookies|authorization|accessToken|refreshToken|localStorage|sessionStorage|apiKey|secret|rawHtml|outerHTML|innerHTML|javascript|script|eval|documentBody|pageSource",
            Pattern.CASE_INSENSITIVE);

    private Json() {}

    /** 生成随机 UUID v4 字符串，用作实体主键或默认请求追踪 ID。 */
    public static String id() {
        return UUID.randomUUID().toString();
    }

    /** 创建一个空的 JSON 对象节点 {@code {}}。 */
    public static ObjectNode obj() {
        return MAPPER.createObjectNode();
    }

    /** 创建一个空的 JSON 数组节点 {@code []}。 */
    public static ArrayNode array() {
        return MAPPER.createArrayNode();
    }

    /**
     * 将 JSON 字符串解析为 {@link JsonNode}。
     * 主要用于解析数据库中已持久化的 {@code *_json} 字段或下游服务响应；
     * 若已落库的数据无法解析，说明存储已损坏，直接抛出 {@link IllegalStateException}。
     */
    public static JsonNode parse(String raw) {
        try {
            return MAPPER.readTree(raw);
        } catch (Exception e) {
            throw new IllegalStateException("Persisted JSON is invalid", e);
        }
    }

    /** 读取必填非空字符串字段并校验最大长度（不通过抛出 422）。 */
    public static String text(JsonNode n, String field, int max) {
        JsonNode v = n.path(field);
        require(v.isTextual() && !v.asText().isBlank() && v.asText().length() <= max, field + " 缺失或过长");
        return v.asText();
    }

    /** 校验字符串是否符合安全标识符白名单（不通过抛出 422）。 */
    public static String identifier(String value) {
        require(value != null && IDENTIFIER.matcher(value).matches(), "标识格式不正确");
        return value;
    }

    /** 从 JSON 对象中提取指定字段并按标识符规则校验。 */
    public static String key(JsonNode node, String name) {
        return identifier(text(node, name, 96));
    }

    /**
     * 读取严格整数类型字段并校验闭区间 {@code [min, max]}。
     * 注意使用 {@code isIntegralNumber() && canConvertToInt()}，避免浮点数（如 {@code 1.5}）或溢出值被静默截断。
     */
    public static int number(JsonNode n, String field, int min, int max) {
        JsonNode v = n.path(field);
        require(v.isIntegralNumber() && v.canConvertToInt() && v.asInt() >= min && v.asInt() <= max, field + " 不是有效整数");
        return v.asInt();
    }

    /** 读取可选布尔字段；仅当字段存在且类型为布尔 {@code true} 时返回 {@code true}。 */
    public static boolean yes(JsonNode n, String field) {
        return n.path(field).isBoolean() && n.path(field).asBoolean();
    }

    /**
     * 字段白名单投影（类比 TypeScript 的 {@code Pick<T, K>}）：
     * 仅从输入对象中提取允许修改的字段，防止客户端提交额外字段引发 Mass Assignment（批量赋值漏洞）。
     */
    public static ObjectNode only(JsonNode node, String... fields) {
        ObjectNode out = obj();
        for (String field : fields) if (node.has(field)) out.set(field, node.get(field));
        return out;
    }

    /** 将 {@code changes} 中的顶层字段合并覆盖到 {@code base}（用于 PATCH 局部更新）。 */
    public static ObjectNode merge(ObjectNode base, JsonNode changes) {
        require(changes.isObject(), "需要 JSON 对象");
        return base.setAll((ObjectNode) changes);
    }

    /**
     * 按 RFC 8785（JCS, JSON Canonicalization Scheme）对 JSON 进行规范化编码。
     *
     * <p>为什么不直接对 {@code object.toString()} 做哈希？
     * 因为语义完全相同的 JSON（例如 {@code {"a":1,"b":2}} 与 {@code {"b":2,"a":1}}）在不同客户端序列化时
     * 键顺序或空白可能不同；经 JCS 规范化排序后，语义等价的 JSON 必然产出完全一致的字节序列，
     * 从而确保 {@code Commands} 幂等请求哈希比对的准确性。
     */
    public static byte[] canonical(JsonNode object) {
        try {
            return new JsonCanonicalizer(object.toString()).getEncodedUTF8();
        } catch (Exception e) {
            throw new Problem(422, "INVALID_INPUT", "无法规范化 JSON");
        }
    }

    /** 先做 JCS 规范化，再计算 SHA-256 摘要（32 字节原始二进制）。 */
    public static byte[] sha(JsonNode object) {
        return hash(canonical(object));
    }

    /** 计算任意字节数组的 SHA-256 摘要（32 字节）。 */
    public static byte[] hash(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** 将字节数组编码为小写十六进制字符串（32 字节 SHA-256 → 64 位 hex）。 */
    public static String hex(byte[] value) {
        return HexFormat.of().formatHex(value);
    }

    /** 校验 64 位小写十六进制 SHA-256 字符串并解码为 32 字节数组（用于书签 URL 哈希查询等）。 */
    public static byte[] unhex(String value) {
        require(value.matches("[a-f0-9]{64}"), "摘要应为 SHA-256");
        return HexFormat.of().parseHex(value);
    }

    /** 以 UTF-8 编码将字符串转为字节数组。 */
    public static byte[] bytes(String value) {
        return value.getBytes(StandardCharsets.UTF_8);
    }

    /**
     * 递归安全审查：限制嵌套深度与集合大小，并拒绝可执行代码片段或凭据字段，同时放行合法的图片 Data URL。
     *
     * <p>防御目标：
     * <ul>
     *   <li>限制最大深度（90 层）与单节点元素数（65536），防止深层嵌套 JSON 引发栈溢出或 CPU 拒绝服务；</li>
     *   <li>拦截包含敏感关键字的键名（如 {@code password}、{@code cookie}、{@code rawHtml}）；</li>
     *   <li>拦截 {@code javascript:}、{@code data:text/html}、{@code <script}、{@code bearer } 等潜在 XSS 或令牌泄露内容；</li>
     *   <li>拒绝 {@code NaN} / {@code Infinity} 等非有限数值，防止写入 MySQL JSON 列时报错。</li>
     * </ul>
     */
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
            // 截图字段使用 data:image/jpeg;base64,... 或 data:image/png;base64,...，属于预期合法负载，直接放行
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
