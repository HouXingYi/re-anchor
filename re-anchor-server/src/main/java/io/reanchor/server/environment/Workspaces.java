package io.reanchor.server.environment;

import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.identifier;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.obj;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Problem;
import io.reanchor.server.infra.Sessions;
import io.reanchor.server.infra.Store;
import java.util.Optional;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class Workspaces {
    private final Store db;
    private final Sessions sessions;

    public Workspaces(Store db, Sessions sessions) {
        this.db = db;
        this.sessions = sessions;
    }

    @Transactional
    public ObjectNode resolve(String resumeEnvId) {
        String owner = sessions.owner();
        var account = db.one("select workspace_id from app_user where id=? for update", owner);
        var primary = find(account.path("workspaceId").textValue(), owner).orElseGet(() -> resolvePrimary(owner));
        return find(resumeEnvId, owner).orElse(primary);
    }

    public ObjectNode owned(String id) {
        return find(id, sessions.owner()).orElseThrow(Problem::missing);
    }

    private Optional<ObjectNode> find(String id, String owner) {
        if (id == null) return Optional.empty();
        return db.maybe(
                "select id,name from environment where id=? and owner_id=? and state='ACTIVE'", identifier(id), owner);
    }

    private ObjectNode resolvePrimary(String owner) {
        // Reuse a workspace with existing policies before an empty one. Pin that decision for all devices.
        var primary = db.maybe(
                        """
                select e.id,e.name from environment e where e.owner_id=? and e.state='ACTIVE'
                order by case when exists (select 1 from access_policy p where p.env_id=e.id) then 0 else 1 end,e.id
                limit 1
                """,
                        owner)
                .orElseGet(() -> create(owner));
        db.write("update app_user set workspace_id=? where id=?", key(primary, "id"), owner);
        return primary;
    }

    private ObjectNode create(String owner) {
        String workspace = id();
        String name = "默认工作区";
        db.write(
                "insert into environment(id,owner_id,name,partition_key,state) values(?,?,?,?,'ACTIVE')",
                workspace,
                owner,
                name,
                "persist:ra-" + workspace);
        return obj().put("id", workspace).put("name", name);
    }
}
