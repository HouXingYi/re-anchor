package io.reanchor.server.ai.controller;

import static io.reanchor.server.common.exception.Problem.require;
import static io.reanchor.server.common.json.Json.bytes;
import static io.reanchor.server.common.json.Json.text;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.ai.client.AgentClient;
import io.reanchor.server.common.web.HttpBoundary;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.web.bind.annotation.*;

/**
 * 【Controller 接口层 / AI 辅助分析代理】接收客户端的页面配置推理请求，转发给下游 Python/Node AI Agent 服务。
 *
 * <p>【核心后端架构要点】为什么这个 POST 接口<strong>刻意不走 {@code Commands.run}、不加 {@code @Transactional}、也不持有任何数据库锁</strong>？
 * <ol>
 *   <li><strong>避免连接池雪崩</strong>：外部大模型调用可能持续数十秒（{@link AgentClient} 超时 90 秒）。
 *       如果在数据库事务或 {@code FOR UPDATE} 行锁内等待外部 HTTP 响应，会长时间占死 HikariCP 数据库连接，
 *       高并发下瞬间耗尽连接池并锁死同一用户的其他正常读写操作；</li>
 *   <li><strong>避免污染幂等回执表</strong>：推理请求携带大体积页面上下文/截图，且属于纯按需只读推理（不修改业务表），
 *       绝不能把页面截图写进 {@code command_receipt} 数据库表中。</li>
 * </ol>
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：Electron 配置助手界面（已通过 {@link HttpBoundary} 与 {@code Sessions} 登录校验）；</li>
 *   <li>下游依赖：{@link AgentClient}（通过 HTTP 转发至下游 Agent 服务，并按白名单透传 {@code X-RA-Trace} 诊断头）。</li>
 * </ul>
 */
@RestController
public class AnalysisApi {
    private final AgentClient client;

    public AnalysisApi(AgentClient client) {
        this.client = client;
    }

    /**
     * 执行按需 AI 配置建议推理（当前仅开放 {@code operation = "configure"}）。
     * 即使下游返回错误状态，也会在抛出脱敏异常前把合法的 {@code X-RA-Trace} 诊断头回写给前端，便于排障追踪。
     */
    @PostMapping("/api/v1/analyze")
    public ObjectNode analyze(@RequestBody ObjectNode data, HttpServletResponse response) {
        // 严格白名单校验操作类型，支持新版 selector（CSS-First）与旧版 configure
        var op = text(data, "operation", 16);
        require("configure".equals(op) || "selector".equals(op), "分析类型无效");
        var json = bytes(data.toString());
        require(json.length <= HttpBoundary.MAX_REQUEST_BYTES, "分析内容超过 16 MiB");
        return client.analyze(json, trace -> response.setHeader(AgentClient.TRACE_HEADER, trace));
    }
}
