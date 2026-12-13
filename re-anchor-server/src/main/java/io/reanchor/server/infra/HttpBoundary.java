package io.reanchor.server.infra;

import jakarta.servlet.*;
import jakarta.servlet.http.*;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.Locale;
import java.util.Set;

@Component
public class HttpBoundary extends OncePerRequestFilter {
    private static final Set<String> HOSTS = Set.of("localhost", "127.0.0.1", "[::1]", "::1");

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String trace = request.getHeader("X-Request-Id");
        boolean validTrace = valid(trace);
        if (!validTrace) trace = Json.id();
        response.setHeader("X-Request-Id", trace);
        response.setHeader("Cache-Control", "no-store");
        if (!HOSTS.contains(request.getServerName().toLowerCase(Locale.ROOT))
                || request.getHeader("Origin") != null || request.getHeader("Sec-Fetch-Site") != null) {
            reject(response, 403, "ORIGIN_DENIED", "仅接受本机主进程请求");
            return;
        }
        if (request.getRequestURI().startsWith("/api/")) {
            if (!"re-anchor-electron".equals(request.getHeader("X-ReAnchor-Client")) || !validTrace) {
                reject(response, 400, "CLIENT_REQUIRED", "客户端或请求标识缺失");
                return;
            }
            if (!request.getMethod().equals("GET")) {
                if (!valid(request.getHeader("Idempotency-Key"))) {
                    reject(response, 400, "IDEMPOTENCY_REQUIRED", "缺少有效的写入幂等键");
                    return;
                }
                if (!"DELETE".equals(request.getMethod()) && (request.getContentType() == null ||
                    !request.getContentType().split(";")[0].trim().equalsIgnoreCase(MediaType.APPLICATION_JSON_VALUE))) {
                    reject(response, 415, "JSON_REQUIRED", "只接受 JSON 数据");
                    return;
                }
                if (request.getContentLengthLong() > 2_097_152) {
                    reject(response, 413, "TOO_LARGE", "请求体超过 2 MiB");
                    return;
                }
            }
        }
        chain.doFilter(request, response);
    }

    private static boolean valid(String value) {
        return value != null && value.matches("[A-Za-z0-9.:_-]{1,128}");
    }
    private static void reject(HttpServletResponse response, int status, String code, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write(Json.obj().put("code", code).put("message", message)
            .put("requestId", response.getHeader("X-Request-Id")).put("retryable", false).toString());
    }
}
