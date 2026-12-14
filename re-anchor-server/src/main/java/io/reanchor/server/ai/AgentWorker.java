package io.reanchor.server.ai;

import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.only;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Problem;
import io.reanchor.server.infra.Store;
import jakarta.annotation.PreDestroy;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/** The outbound call runs outside both short transactions. Unconfirmed calls are never retried on restart. */
@Service
class AgentWorker {
    private static final int CONCURRENCY = 2;
    private static final int QUEUE_CAPACITY = 32;
    private static final Set<String> UNFINISHED = Set.of("RUNNING", "QUEUED");
    private final Store db;
    private final AgentClient agent;
    private final TransactionTemplate transactions;
    private final JobBaseline baseline;
    private final ExecutorService executor = new ThreadPoolExecutor(
            CONCURRENCY,
            CONCURRENCY,
            0,
            TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<>(QUEUE_CAPACITY),
            Thread.ofPlatform().name("agent-", 0).factory());

    AgentWorker(Store db, AgentClient agent, TransactionTemplate transactions, JobBaseline baseline) {
        this.db = db;
        this.agent = agent;
        this.transactions = transactions;
        this.baseline = baseline;
    }

    @PreDestroy
    void shutdown() {
        executor.shutdownNow();
    }

    @EventListener(ApplicationReadyEvent.class)
    public void recover() {
        transactions.executeWithoutResult(tx -> {
            db.lockControl();
            db.write(
                    "update ai_job set status='FAILED',error_code='AI_INTERRUPTED' where status in ('QUEUED','RUNNING')");
            db.write("update ai_turn set status='FAILED' where status in ('QUEUED','RUNNING')");
        });
    }

    void submitAfterCommit(String id, int turn, ObjectNode request) {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                try {
                    executor.execute(() -> invoke(id, turn, request));
                } catch (RejectedExecutionException e) {
                    CompletableFuture.runAsync(() -> save(id, turn, null, "AI_BUSY", 0));
                }
            }
        });
    }

    private boolean claim(String id, int turn) {
        var acquired = transactions.execute(tx -> {
            db.lockControl();
            if (db.write("update ai_job set status='RUNNING' where id=? and turn=? and status='QUEUED'", id, turn) != 1)
                return false;
            db.write("update ai_turn set status='RUNNING' where job_id=? and turn_no=?", id, turn);
            return true;
        });
        return Boolean.TRUE.equals(acquired);
    }

    private void invoke(String id, int turn, ObjectNode request) {
        if (!claim(id, turn)) return;
        long start = System.nanoTime();
        ObjectNode output = null;
        String error = null;
        try {
            output = AgentProtocol.response(request, agent.turn(request));
        } catch (Problem e) {
            error = e.code;
        } catch (Exception e) {
            error = "INVALID_AI_RESPONSE";
        }
        save(id, turn, output, error, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start));
    }

    private String nextState(ObjectNode job, ObjectNode result, String error) {
        if (baseline.stale(job)) return "STALE";
        if (error != null) return "FAILED";
        return switch (key(result, "kind")) {
            case "clarify", "requestContext" -> "WAITING_USER";
            case "previewCandidate" -> "WAITING_PREVIEW";
            default -> "COMPLETED";
        };
    }

    private void save(String id, int turn, ObjectNode result, String error, long duration) {
        transactions.executeWithoutResult(tx -> {
            db.lockControl();
            var job = db.one("select * from ai_job where id=?", id);
            if (job.get("turn").asInt() != turn || !UNFINISHED.contains(key(job, "status"))) return;
            String status = nextState(job, result, error);
            String storedResult = result == null || status.equals("STALE") ? null : result.toString();
            var audit = result == null ? obj() : only(result, "kind", "mode", "promptVersion", "model", "usage");
            audit.put("durationMs", duration);
            db.write(
                    "update ai_turn set status=?,audit_json=? where job_id=? and turn_no=?",
                    status,
                    audit.toString(),
                    id,
                    turn);
            db.write(
                    "update ai_job set status=?,error_code=?,result_json=?,updated_at=? where id=? and turn=?",
                    status,
                    error,
                    storedResult,
                    db.now(),
                    id,
                    turn);
        });
    }
}
