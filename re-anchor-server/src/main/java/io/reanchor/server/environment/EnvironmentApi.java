package io.reanchor.server.environment;

import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.text;
import static io.reanchor.server.infra.Problem.check;

import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Commands;
import io.reanchor.server.infra.Sessions;
import io.reanchor.server.infra.Store;
import java.util.List;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
public class EnvironmentApi {
    private final EnvironmentMapper mapper;
    private final Store store;
    private final Commands commands;
    private final Sessions sessions;

    public EnvironmentApi(EnvironmentMapper mapper, Store store, Commands commands, Sessions sessions) {
        this.sessions = sessions;
        this.mapper = mapper;
        this.store = store;
        this.commands = commands;
    }

    @GetMapping("/environments")
    public List<Environment> list() {
        return mapper.selectList(new QueryWrapper<Environment>()
                .eq("owner_id", sessions.owner())
                .eq("state", "ACTIVE")
                .orderByAsc("id"));
    }

    @PostMapping("/environments")
    public ObjectNode create(@RequestBody ObjectNode body) {
        return commands.run("createEnvironment", body, () -> {
            var env = new Environment();
            env.id = id();
            env.ownerId = sessions.owner();
            env.name = text(body, "name", 160);
            env.partitionKey = "persist:ra-" + env.id;
            env.state = "ACTIVE";
            mapper.insert(env);
            return get(env.id);
        });
    }

    @GetMapping("/environments/{id}")
    public ObjectNode get(@PathVariable String id) {
        return store.one(
                "select id,name,partition_key,state from environment where id=? and state='ACTIVE' and owner_id=?",
                id,
                sessions.owner());
    }

    @PatchMapping("/environments/{id}")
    public ObjectNode rename(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("renameEnvironment", body, () -> {
            get(id);
            store.write(
                    "update environment set name=? where id=? and owner_id=?",
                    text(body, "name", 160),
                    id,
                    sessions.owner());
            return get(id);
        });
    }

    @DeleteMapping("/environments/{id}")
    public ObjectNode remove(@PathVariable String id, @RequestParam(defaultValue = "false") boolean partitionCleared) {
        return commands.run("deleteEnvironment", obj(), () -> {
            get(id);
            check(
                    store.maybe("select id from access_policy where env_id=? limit 1", id)
                            .isEmpty(),
                    "ENV_IN_USE",
                    "环境仍有关联策略");
            check(partitionCleared, "PARTITION_REQUIRED", "请先确认浏览器分区已清除");
            mapper.deleteById(id);
            return obj().put("id", id).put("state", "DELETED");
        });
    }
}
