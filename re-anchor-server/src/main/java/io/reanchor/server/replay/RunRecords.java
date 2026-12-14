package io.reanchor.server.replay;

import static io.reanchor.server.infra.Json.array;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.only;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import java.util.List;
import org.springframework.stereotype.Service;

/** Read-only view of the immutable launch snapshot and the current execution journal. */
@Service
public class RunRecords {
    private static final int HISTORY_LIMIT = 200;
    private final Store db;

    public RunRecords(Store db) {
        this.db = db;
    }

    public ObjectNode get(String id) {
        var run = db.one("select * from replay_run where id=?", id);
        expandSnapshot(run);
        run.set("stepEvents", db.list("select * from run_step where run_id=? order by step_no", id));
        return run;
    }

    private static void expandSnapshot(ObjectNode run) {
        String id = key(run, "id");
        var snapshot = (ObjectNode) run.remove("snapshot");
        snapshot.remove("revision");
        run.setAll(snapshot);
        run.put("runId", id);
        run.set("trigger", run.remove("runTrigger"));
        run.put("total", run.path("steps").size());
        if (run.hasNonNull("result")) run.setAll(only(run.path("result"), "observation", "message", "decision"));

        run.set("finishedAt", run.get("endedAt"));
    }

    public ArrayNode history(String taskId) {
        var rows = taskId == null
                ? db.rows("select * from replay_run order by started_at desc limit ?", HISTORY_LIMIT)
                : db.rows(
                        "select * from replay_run where task_id=? order by started_at desc limit ?",
                        taskId,
                        HISTORY_LIMIT);
        var result = array();
        for (var row : rows) {
            expandSnapshot(row);
            row.remove(List.of("steps", "fingerprint", "result"));
            result.add(row);
        }
        return result;
    }
}
