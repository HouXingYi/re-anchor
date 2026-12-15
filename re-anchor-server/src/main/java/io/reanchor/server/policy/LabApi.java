package io.reanchor.server.policy;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Commands;
import io.reanchor.server.infra.Store;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class LabApi {
    private final Store db;
    private final Catalog catalog;
    private final Commands commands;
    private final LabSamples samples;

    public LabApi(Store db, Catalog catalog, Commands commands, LabSamples samples) {
        this.db = db;
        this.catalog = catalog;
        this.commands = commands;
        this.samples = samples;
    }

    @PostMapping("/cases")
    public ObjectNode create(@RequestBody ObjectNode data) {
        return commands.run("lab.sample", data, () -> samples.standalone(data));
    }

    @PatchMapping("/cases/{id}")
    public ObjectNode annotate(@PathVariable String id, @RequestBody ObjectNode data) {
        return commands.run("lab.annotate", data, () -> samples.annotate(id, data));
    }

    @GetMapping("/cases/{id}")
    public ObjectNode detail(@PathVariable String id) {
        var item = db.one("select * from lab_sample where id=?", id);
        if (item.path("fingerprint").isEmpty()) item.remove("fingerprint");
        if (!item.hasNonNull("before")) item.remove("before");
        if (!item.hasNonNull("report")) item.remove("report");
        return item;
    }

    @DeleteMapping("/cases/{id}")
    public ObjectNode remove(@PathVariable String id) {
        return commands.run("lab.remove", obj(), () -> catalog.remove("lab_sample", id));
    }

    @GetMapping("/reports")
    public ArrayNode reports(@RequestParam String envId) {
        catalog.environment(envId);
        return db.list("select * from lab_report where env_id=? order by created_at desc,id", envId);
    }

    @PostMapping("/reports")
    public ObjectNode report(@RequestBody ObjectNode data) {
        return commands.run("lab.report", data, () -> {
            String env = key(data, "envId");
            catalog.environment(env);
            var items = data.path("results");
            require(items.isArray() && !items.isEmpty(), "缺少用例运行结果");
            String id = id();
            db.write(
                    "insert into lab_report(id,env_id,sdk_version,results_json,created_at) values(?,?,?,?,?)",
                    id,
                    env,
                    text(data, "sdkVersion", 128),
                    items.toString(),
                    db.now());
            return db.one("select * from lab_report where id=?", id);
        });
    }
}
