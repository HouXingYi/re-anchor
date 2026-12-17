package io.reanchor.server.environment;

import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/workspace")
public class WorkspaceApi {
    private final Workspaces workspaces;

    public WorkspaceApi(Workspaces workspaces) {
        this.workspaces = workspaces;
    }

    @GetMapping
    public ObjectNode current(@RequestParam(required = false) String resumeEnvId) {
        return workspaces.resolve(resumeEnvId);
    }

    @GetMapping("/{id}")
    public ObjectNode workspace(@PathVariable String id) {
        return workspaces.owned(id);
    }
}
