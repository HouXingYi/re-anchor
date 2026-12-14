package io.reanchor.server.ai;

import static io.reanchor.server.infra.Json.id;
import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.number;
import static io.reanchor.server.infra.Json.unhex;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.revision;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import java.util.Set;
import org.springframework.stereotype.Service;

/** User-visible task state. Enqueue only after the caller commits the matching command receipt. */
@Service
public class Jobs {
    private static final int MAX_TURNS = 200;
    private final Store db;
    private final JobBaseline baseline;
    private final AgentWorker worker;

    public Jobs(Store db, JobBaseline baseline, AgentWorker worker) {
        this.db = db;
        this.baseline = baseline;
        this.worker = worker;
    }

    public ObjectNode get(String id) {
        var job = db.one("select * from ai_job where id=?", id).put("jobId", id);
        if (job.at("/result/mode").isTextual()) job.set("mode", job.at("/result/mode"));
        return job;
    }

    public ObjectNode create(ObjectNode body) {
        String operation = AgentProtocol.operation(body);
        String draft = body.path("draftId").asText(null);
        String runId = body.path("runId").asText(null);
        Integer version = baseline.validate(operation, draft, runId, body);
        String id = id();
        db.write(
                """
            insert into ai_job(id,operation,status,turn,draft_id,draft_revision,run_id,created_at,updated_at)
            values(?,?,'QUEUED',1,?,?,?,?,?)
            """,
                id,
                operation,
                draft,
                version,
                runId,
                db.now(),
                db.now());
        return queue(id, 1, operation, body);
    }

    public ObjectNode next(String id, ObjectNode body) {
        ObjectNode job = get(id);
        String status = key(job, "status");
        check(Set.of("WAITING_USER", "WAITING_PREVIEW").contains(status), "INVALID_STATE", "该轮已结束");
        int current = job.get("turn").asInt();
        revision(number(body, "turn", 1, MAX_TURNS - 1), current);
        if (status.equals("WAITING_PREVIEW"))
            check(key(body, "toolCallId").equals(job.at("/result/toolCallId").asText()), "AI_STALE", "工具调用已过期");
        check(!baseline.stale(job), "AI_STALE", "分析基准已变化");
        db.write(
                "update ai_job set turn=?,status='QUEUED',result_json=null,updated_at=? where id=?",
                current + 1,
                db.now(),
                id);
        return queue(id, current + 1, key(job, "operation"), body);
    }

    public ObjectNode cancel(String id) {
        int cancelled = db.write(
                """
            update ai_job set status='CANCELLED',result_json=null,updated_at=?
            where id=? and status in ('QUEUED','RUNNING','WAITING_USER','WAITING_PREVIEW')
            """,
                db.now(),
                id);
        if (cancelled > 0)
            db.write("update ai_turn set status='CANCELLED' where job_id=? and status in ('QUEUED','RUNNING')", id);
        return get(id);
    }

    private ObjectNode queue(String id, int turn, String operation, ObjectNode body) {
        var request = AgentProtocol.request(id, turn, operation, body.path("context"));
        db.write(
                "insert into ai_turn(job_id,turn_no,input_hash,status,tool_call_id) values(?,?,?,'QUEUED',?)",
                id,
                turn,
                unhex(request.get("inputHash").asText()),
                body.path("toolCallId").asText(null));
        worker.submitAfterCommit(id, turn, request);
        return get(id);
    }
}
