package io.reanchor.server.system.controller;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.ai.client.AgentClient;
import io.reanchor.server.common.json.Json;
import io.reanchor.server.persistence.Store;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 【Controller 接口层 / 系统探针与能力协商】对外暴露服务健康检查与协议能力清单接口。
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：容器健康探针（{@code HealthProbe}）、Electron 客户端启动自检与能力协商；</li>
 *   <li>下游依赖：{@link Store}（探测数据库连通性）、{@link AgentClient}（探测下游 AI 分析服务是否在线）。</li>
 * </ul>
 */
@RestController
public class HealthApi {
    private final Store store;
    private final AgentClient agent;

    public HealthApi(Store store, AgentClient agent) {
        this.store = store;
        this.agent = agent;
    }

    /**
     * 服务健康检查端点（兼容三种常见探针路径）。
     *
     * <p>为什么不直接返回 {@code {"status": "UP"}} 而是查询一次 {@code policy_write_lock}？
     * 这属于<strong>深度健康检查（Readiness Check）</strong>：只有当 Spring 容器已就绪、
     * 数据库连接池可用且 Flyway 迁移已成功初始化基础表时，才返回 200 UP；
     * 若数据库断连，{@link Store#one} 抛出的异常会被 {@code Errors} 转为 503，通知容器编排层尚未就绪。
     */
    @GetMapping({"/health", "/actuator/health", "/api/v1/health"})
    public ObjectNode health() {
        store.one("select id from policy_write_lock where id=1");
        return Json.obj().put("status", "UP");
    }

    /**
     * 查询服务端支持的协议版本、指纹 Schema 版本、DOM 引擎策略以及 AI 分析服务的实时可用模式。
     *
     * <p>该接口受 {@code Sessions} 拦截器保护（需要登录态），客户端据此决定 UI 中是否开放 AI 辅助配置入口。
     */
    @GetMapping("/api/v1/capabilities")
    public ObjectNode capabilities() {
        var mode = agent.mode();
        var result = Json.obj()
                .put("name", "Re:Anchor")
                .put("protocolVersion", 1)
                .put("schemaVersion", 1)
                .put("enginePolicy", "dom-v1")
                .put("aiAvailable", !mode.equals("off"))
                .put("mode", mode);
        result.putArray("schemaVersions").add(1);
        result.putArray("enginePolicies").add("dom-v1");
        return result;
    }
}
