package io.reanchor.server.infra;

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

@Component
public class HttpBoundary extends OncePerRequestFilter {
    public static final int MAX_REQUEST_BYTES = 16 * 1024 * 1024;
    static final String IDEMPOTENCY_KEY = "Idempotency-Key";
    static final String REQUEST_ID = "X-Request-Id";
    private final Set<String> hosts = new HashSet<>(Set.of("localhost", "127.0.0.1", "[::1]", "::1"));

    @Value("${RA_ALLOWED_HOSTS:}")
    void allowHosts(String names) {
        for (String item : names.split(",")) {
            if (!item.isBlank()) hosts.add(item.strip().toLowerCase(Locale.ROOT));
        }
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String trace = request.getHeader(REQUEST_ID);
        boolean validTrace = valid(trace);
        if (!validTrace) trace = Json.id();
        response.setHeader(REQUEST_ID, trace);
        response.setHeader("Cache-Control", "no-store");
        if (!hosts.contains(request.getServerName().toLowerCase(Locale.ROOT))
                || request.getHeader("Origin") != null
                || request.getHeader("Sec-Fetch-Site") != null) {
            reject(response, 403, "ORIGIN_DENIED", "请求来源或服务主机未获允许");
            return;
        }
        if (request.getRequestURI().startsWith("/api/") && !accepted(request, response, validTrace)) return;
        chain.doFilter(request, response);
    }

    private static boolean accepted(HttpServletRequest request, HttpServletResponse response, boolean validTrace)
            throws IOException {
        if (!"re-anchor-electron".equals(request.getHeader("X-ReAnchor-Client")) || !validTrace) {
            reject(response, 400, "CLIENT_REQUIRED", "客户端或请求标识缺失");
            return false;
        }
        if (request.getMethod().equals("GET")) return true;
        if (!valid(request.getHeader(IDEMPOTENCY_KEY))) {
            reject(response, 400, "IDEMPOTENCY_REQUIRED", "缺少有效的写入幂等键");
            return false;
        }
        String contentType = request.getContentType();
        if (!"DELETE".equals(request.getMethod())
                && (contentType == null
                        || !contentType.split(";", 2)[0].trim().equalsIgnoreCase(MediaType.APPLICATION_JSON_VALUE))) {
            reject(response, 415, "JSON_REQUIRED", "只接受 JSON 数据");
            return false;
        }
        if (request.getContentLengthLong() > MAX_REQUEST_BYTES) {
            reject(response, 413, "TOO_LARGE", "请求体超过 16 MiB");
            return false;
        }
        return true;
    }

    private static boolean valid(String value) {
        return value != null && value.matches("[A-Za-z0-9.:_-]{1,128}");
    }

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
