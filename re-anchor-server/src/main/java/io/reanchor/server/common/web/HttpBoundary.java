package io.reanchor.server.common.web;

import io.reanchor.server.common.json.Json;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 【Web 过滤器层 / Servlet Filter】HTTP 入口安全边界，在请求进入 Spring MVC 路由之前最先执行。
 *
 * <p>给前端工程师的对照理解：
 * Spring Boot 请求处理管道按顺序经过 {@code Servlet Filter (HttpBoundary)} →
 * {@code Spring MVC HandlerInterceptor (Sessions)} → {@code @RestController (各 *Api)} →
 * {@code @RestControllerAdvice (Errors)}。
 * 继承 {@link OncePerRequestFilter} 确保每个 HTTP 请求只会被本过滤器精确执行一次。
 *
 * <p>核心职责（第一道防线）：
 * <ol>
 *   <li><strong>全链路请求 ID 与防缓存</strong>：回写 {@code X-Request-Id} 便于排查日志，设置 {@code Cache-Control: no-store} 禁止中间层缓存敏感响应；</li>
 *   <li><strong>防浏览器跨站/DNS 重绑定攻击</strong>：仅允许白名单 Host（本机回环 + {@code RA_ALLOWED_HOSTS}），
 *       且直接拒绝携带浏览器标准跨域头 {@code Origin} 或 {@code Sec-Fetch-Site} 的请求（只放行 Electron 主进程直连）；</li>
 *   <li><strong>API 契约预检</strong>：所有 {@code /api/**} 请求必须携带客户端标识 {@code X-ReAnchor-Client: re-anchor-electron}
 *       和合法 {@code X-Request-Id}；非 GET 写请求必须携带 {@code Idempotency-Key}、JSON Content-Type（DELETE 除外）且体积不超过 16 MiB。</li>
 * </ol>
 *
 * <p>注意：Filter 运行在 Spring MVC 的 {@code DispatcherServlet} 之外，因此 {@code @RestControllerAdvice (Errors)}
 * 捕获不到 Filter 中抛出的异常；本类通过 {@link #reject} 直接按统一格式写出 JSON 错误响应并短路返回。
 */
@Component
public class HttpBoundary extends OncePerRequestFilter {
    /** 单个请求体允许的最大字节数（16 MiB），需容纳页面 DOM 快照与高清截图，同时防止内存耗尽。 */
    public static final int MAX_REQUEST_BYTES = 16 * 1024 * 1024;

    /** 写操作强制要求的幂等键请求头名称，下游由 {@code Commands} 消费。 */
    public static final String IDEMPOTENCY_KEY = "Idempotency-Key";

    /** 请求追踪 ID 头部名称，贯穿请求日志与错误响应 {@code requestId} 字段。 */
    public static final String REQUEST_ID = "X-Request-Id";

    /** 允许访问的 Host 白名单，默认仅放行本机回环地址。 */
    private final Set<String> hosts = new HashSet<>(Set.of("localhost", "127.0.0.1", "[::1]", "::1"));

    /**
     * 通过环境变量 {@code RA_ALLOWED_HOSTS}（逗号分隔）动态扩展允许的 Host 白名单，
     * 便于反向代理部署或测试环境按域名接入。
     */
    @Value("${RA_ALLOWED_HOSTS:}")
    void allowHosts(String names) {
        for (String item : names.split(",")) {
            if (!item.isBlank()) hosts.add(item.strip().toLowerCase(Locale.ROOT));
        }
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        // 1. 解析或生成追踪 ID，并立即写入响应头（确保后续任何拒绝或异常响应都能附带同一个 requestId）
        String trace = request.getHeader(REQUEST_ID);
        boolean validTrace = valid(trace);
        if (!validTrace) trace = Json.id();
        response.setHeader(REQUEST_ID, trace);
        response.setHeader("Cache-Control", "no-store");

        // 2. Host 白名单与浏览器来源阻断：
        // 普通网页脚本向本机 127.0.0.1 发起 fetch/XHR 时，浏览器会强制附加 Origin / Sec-Fetch-Site 头，
        // 在此处一律返回 403 ORIGIN_DENIED，阻断来自任意网页的跨站探测与 CSRF 攻击。
        if (!hosts.contains(request.getServerName().toLowerCase(Locale.ROOT))
                || request.getHeader("Origin") != null
                || request.getHeader("Sec-Fetch-Site") != null) {
            reject(response, 403, "ORIGIN_DENIED", "请求来源或服务主机未获允许");
            return;
        }

        // 3. 仅对 /api/** 业务接口校验客户端协议头与写请求契约；/health 等探针端点直接放行
        if (request.getRequestURI().startsWith("/api/") && !accepted(request, response, validTrace)) return;

        // 4. 放行至下一过滤器及 Spring MVC 处理链
        chain.doFilter(request, response);
    }

    /** 校验 {@code /api/**} 业务请求的客户端身份、幂等键、Content-Type 与请求体长度上限。 */
    private static boolean accepted(HttpServletRequest request, HttpServletResponse response, boolean validTrace)
            throws IOException {
        if (!"re-anchor-electron".equals(request.getHeader("X-ReAnchor-Client")) || !validTrace) {
            reject(response, 400, "CLIENT_REQUIRED", "客户端或请求标识缺失");
            return false;
        }
        // 只读 GET 请求无副作用，不需要幂等键或 JSON 请求体
        if (request.getMethod().equals("GET")) return true;

        // 所有写请求（POST/PATCH/DELETE 等）强制要求有效幂等键，配合 Commands 层防止网络重试造成重复写入
        if (!valid(request.getHeader(IDEMPOTENCY_KEY))) {
            reject(response, 400, "IDEMPOTENCY_REQUIRED", "缺少有效的写入幂等键");
            return false;
        }
        // 除 DELETE（通常无请求体）外，其余写请求必须声明 application/json（忽略 charset 等参数后缀）
        String contentType = request.getContentType();
        if (!"DELETE".equals(request.getMethod())
                && (contentType == null
                        || !contentType.split(";", 2)[0].trim().equalsIgnoreCase(MediaType.APPLICATION_JSON_VALUE))) {
            reject(response, 415, "JSON_REQUIRED", "只接受 JSON 数据");
            return false;
        }
        // 基于 Content-Length 做前置快速拒绝；若采用 chunked 传输（length == -1），下游 Commands/AnalysisApi 还会按实际字节数再次兜底校验
        if (request.getContentLengthLong() > MAX_REQUEST_BYTES) {
            reject(response, 413, "TOO_LARGE", "请求体超过 16 MiB");
            return false;
        }
        return true;
    }

    /** 校验头部标识（X-Request-Id / Idempotency-Key）格式：1~128 位安全 ASCII 字符，防日志注入与超长键攻击。 */
    private static boolean valid(String value) {
        return value != null && value.matches("[A-Za-z0-9.:_-]{1,128}");
    }

    /** 在 Filter 层直接写出与 {@link Errors} 格式完全一致的 JSON 错误响应并中止链路。 */
    private static void reject(HttpServletResponse response, int status, String code, String message)
            throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter()
                .write(Json.obj()
                        .put("code", code)
                        .put("message", message)
                        .put("requestId", response.getHeader(REQUEST_ID))
                        .put("retryable", false)
                        .toString());
    }
}
