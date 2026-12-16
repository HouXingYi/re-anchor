package io.reanchor.server.infra;

import static io.reanchor.server.infra.Json.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/** Only the service resolves an owner. Never accept an account ID from the caller. */
@Component
public class Sessions implements WebMvcConfigurer, HandlerInterceptor {
    private static final String PRINCIPAL = Sessions.class.getName();
    private final Store db;
    private final HttpServletRequest request;

    public Sessions(Store db, HttpServletRequest request) {
        this.db = db;
        this.request = request;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(this)
                .addPathPatterns("/api/**")
                .excludePathPatterns("/api/v1/login", "/api/v1/health", "/api/v1/openapi");
    }

    @Override
    public boolean preHandle(HttpServletRequest req, HttpServletResponse resp, Object handler) {
        var user = db.maybe(
                        """
                select u.id,u.name from login_session s join app_user u on u.id=s.owner_id
                where s.token_hash=? and s.expires_at>?
                """,
                        tokenHash(req),
                        db.now())
                .orElseThrow(Sessions::unauthorized);
        req.setAttribute(PRINCIPAL, user);
        return true;
    }

    public String owner() {
        return key(current(), "id");
    }

    ObjectNode current() {
        if (request.getAttribute(PRINCIPAL) instanceof ObjectNode user) return user;
        throw unauthorized();
    }

    void logout() {
        db.write("delete from login_session where token_hash=?", tokenHash(request));
    }

    private static byte[] tokenHash(HttpServletRequest req) {
        String auth = req.getHeader("Authorization");
        if (auth == null || !auth.matches("Bearer [a-f0-9]{64}")) throw unauthorized();
        return hash(bytes(auth.substring(7)));
    }

    private static Problem unauthorized() {
        return new Problem(401, "LOGIN_REQUIRED", "请重新登录");
    }
}
