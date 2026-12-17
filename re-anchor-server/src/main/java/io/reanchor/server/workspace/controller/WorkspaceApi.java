package io.reanchor.server.workspace.controller;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.workspace.service.Workspaces;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 【Controller 接口层 / 工作区】提供当前账号主工作区的解析（含懒初始化）以及按 ID 校验工作区归属的端点。
 *
 * <p>说明：本类保持极薄的 HTTP 适配层职责（仅接收参数并委托给 Service），
 * 所有事务、行锁与主工作区选择策略均沉淀在 {@link Workspaces} 服务层中。
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：Electron 客户端初始化与恢复上次工作区；</li>
 *   <li>下游依赖：{@link Workspaces}。</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/v1/workspace")
public class WorkspaceApi {
    private final Workspaces workspaces;

    public WorkspaceApi(Workspaces workspaces) {
        this.workspaces = workspaces;
    }

    /**
     * 解析当前用户应进入的工作区（若尚未建立主工作区则自动挑选或创建并持久化固定）。
     *
     * @param resumeEnvId 可选参数：客户端尝试恢复的历史工作区 ID；仅当该工作区存在且归属当前用户时才采用，否则安全回退至主工作区
     */
    @GetMapping
    public ObjectNode current(@RequestParam(required = false) String resumeEnvId) {
        return workspaces.resolve(resumeEnvId);
    }

    /** 按 ID 查询当前用户拥有的活跃工作区；若不存在或属于他人则返回 404。 */
    @GetMapping("/{id}")
    public ObjectNode workspace(@PathVariable String id) {
        return workspaces.owned(id);
    }
}
