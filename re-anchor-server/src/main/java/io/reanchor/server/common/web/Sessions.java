package io.reanchor.server.common.web;

import static io.reanchor.server.common.json.Json.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import io.reanchor.server.persistence.Store;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * 【Web 拦截器层 / HandlerInterceptor】基于 Bearer Token 的会话认证与当前登录主体解析器。
 *
 * <p>核心安全原则：<strong>资源归属者（owner）只能由服务端根据已验证的会话解析，绝不接受客户端参数传入 accountId / ownerId。</strong>
 *
 * <p>给前端工程师的两个关键机制说明：
 * <ol>
 *   <li><strong>为什么数据库中只存 {@code token_hash} 而不存明文 token？</strong>
 *       登录接口把随机生成的 64 位 hex token 返回给客户端，而数据库 {@code login_session} 只保存它的 SHA-256 哈希。
 *       每次请求时对 {@code Authorization: Bearer <token>} 重新哈希后再查表，即使数据库只读泄露，攻击者也无法直接拿哈希冒充登录态；</li>
 *   <li><strong>为什么单例 Bean 可以注入 {@link HttpServletRequest} 而不会串请求？</strong>
 *       Spring MVC 注入给单例 Bean 的 {@code HttpServletRequest} 实际上是一个基于 {@code ThreadLocal} 的动态代理对象，
 *       每个工作线程在调用 {@code request.getAttribute(...)} 时，都会自动路由到当前线程正在处理的那个 HTTP 请求上下文。</li>
 * </ol>
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游：实现 {@link WebMvcConfigurer} 将自身注册为 {@code /api/**} 的路由守卫（白名单除外）；</li>
 *   <li>下游：依赖 {@link Store} 查询/删除 {@code login_session}，并向所有 Controller / Service / {@code Commands} 暴露 {@link #owner()}。</li>
 * </ul>
 */
@Component
public class Sessions implements WebMvcConfigurer, HandlerInterceptor {
    /** 存放在 HttpServletRequest attribute 中的当前用户对象键名，使用全限定类名避免冲突。 */
    private static final String PRINCIPAL = Sessions.class.getName();

    private final Store db;
    private final HttpServletRequest request;

    public Sessions(Store db, HttpServletRequest request) {
        this.db = db;
        this.request = request;
    }

    /**
     * 注册 Spring MVC 拦截器路由规则：
     * 拦截所有 {@code /api/**} 业务接口，仅放行登录、健康检查与 OpenAPI 文档三个公开端点。
     */
    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(this)
                .addPathPatterns("/api/**")
                .excludePathPatterns("/api/v1/login", "/api/v1/health", "/api/v1/openapi");
    }

    /**
     * 在进入 Controller 方法之前执行鉴权：
     * 提取 Bearer Token → 计算 SHA-256 哈希 → 联查有效且未过期的 {@code login_session + app_user}。
     * 验证通过后将当前用户（{@code {id, name}}）绑定到本次请求属性中；无效或过期则抛出 {@code 401 LOGIN_REQUIRED}。
     */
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

    /** 获取当前已认证用户的唯一主键 ID（用于所有数据库查询与写入的租户/账号隔离）。 */
    public String owner() {
        return key(current(), "id");
    }

    /** 获取当前请求上下文中已解析的用户基本信息（{@code {id, name}}），若上下文缺失则视为未登录。 */
    public ObjectNode current() {
        if (request.getAttribute(PRINCIPAL) instanceof ObjectNode user) return user;
        throw unauthorized();
    }

    /** 注销当前令牌对应的单条会话记录（同一账号在其他设备的会话不受影响）。 */
    public void logout() {
        db.write("delete from login_session where token_hash=?", tokenHash(request));
    }

    /** 校验 {@code Authorization: Bearer <64位小写hex>} 格式并计算其 SHA-256 哈希字节数组。 */
    private static byte[] tokenHash(HttpServletRequest req) {
        String auth = req.getHeader("Authorization");
        if (auth == null || !auth.matches("Bearer [a-f0-9]{64}")) throw unauthorized();
        return hash(bytes(auth.substring(7)));
    }

    private static Problem unauthorized() {
        return new Problem(401, "LOGIN_REQUIRED", "请重新登录");
    }
}
