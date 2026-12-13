package io.reanchor.server.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.healing.Repairs;
import io.reanchor.server.infra.*;
import jakarta.annotation.PreDestroy;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Pattern;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.*;

@Service
public class Jobs {
    private static final Set<String> CONTEXT = Set.of("role","name","intent","scope","count","hasPeers",
        "features","candidates","steps","reasonCode","evidenceSetId","feedback");
    private static final Pattern PRIVATE = Pattern.compile("(?i)https?://|<[/!a-z]|(?:password|token|secret|cookie|authorization|api.key|密码|验证码)\\s*[:=：]|bearer +|sk-[a-z0-9_-]{12,}");
    private final Store db;
    private final AgentClient agent;
    private final TransactionTemplate transactions;
    private final Repairs repairs;
    private final ExecutorService executor = new ThreadPoolExecutor(2,2,0,TimeUnit.MILLISECONDS,
        new ArrayBlockingQueue<>(32),Thread.ofPlatform().name("agent-",0).factory());

    public Jobs(Store db, AgentClient agent, TransactionTemplate transactions, Repairs repairs) {
        this.db = db; this.agent = agent; this.transactions = transactions; this.repairs = repairs;
    }
    @PreDestroy void shutdown() { executor.shutdownNow(); }

    @EventListener(ApplicationReadyEvent.class)
    public void recover() {
        transactions.executeWithoutResult(tx -> {
            db.lockControl();
            db.write("update ai_job set status='FAILED',error_code='AI_INTERRUPTED' where status in ('QUEUED','RUNNING')");
            db.write("update ai_turn set status='FAILED' where status in ('QUEUED','RUNNING')");
        });
    }

    public ObjectNode get(String id) {
        var job = db.one("select * from ai_job where id=?",id).put("jobId",id);
        if (job.at("/result/mode").isTextual()) job.set("mode",job.at("/result/mode"));
        return job;
    }

    public ObjectNode create(ObjectNode body) {
        String operation = text(body,"operation",24);
        require(Set.of("suggestIntent","compileIntent","assessPath","repair").contains(operation), "未知分析类型");
        String draft = body.path("draftId").asText(null);
        String runId = body.path("runId").asText(null);
        Integer version = null;
        if (draft != null) {
            var d = db.one("select * from draft where id=?",draft);
            check("EDITING".equals(d.get("status").asText()),"AI_STALE","草稿已失效");
            version = d.get("draftRevision").asInt();
            if (body.has("draftRevision")) revision(body.get("draftRevision").asInt(),version);
        }
        if (operation.equals("repair")) {
            require(runId != null,"修复分析必须绑定失败运行");
            repairs.eligible(runId);
        } else require(runId == null,"只有修复分析需要关联运行");
        String id = id();
        db.write("""
            insert into ai_job(id,operation,status,turn,draft_id,draft_revision,run_id,created_at,updated_at)
            values(?,?,'QUEUED',1,?,?,?,?,?)
            """, id,operation,draft,version,runId,db.now(),db.now());
        return queue(id,1,operation,body);
    }

    public ObjectNode next(String id, ObjectNode body) {
        ObjectNode job = get(id);
        String status = key(job,"status");
        check(Set.of("WAITING_USER","WAITING_PREVIEW").contains(status),"INVALID_STATE","该轮已结束");
        int current = job.get("turn").asInt();
        revision(number(body,"turn",1,199), current);
        if (status.equals("WAITING_PREVIEW"))
            check(key(body,"toolCallId").equals(job.at("/result/toolCallId").asText()), "AI_STALE","工具调用已过期");
        check(!stale(job),"AI_STALE","分析基准已变化");
        db.write("update ai_job set turn=?,status='QUEUED',result_json=null,updated_at=? where id=?",current+1,db.now(),id);
        return queue(id,current+1,key(job,"operation"),body);
    }

    public ObjectNode cancel(String id) {
        int n = db.write("""
            update ai_job set status='CANCELLED',result_json=null,updated_at=?
            where id=? and status in ('QUEUED','RUNNING','WAITING_USER','WAITING_PREVIEW')
            """,db.now(),id);
        if (n > 0) db.write("update ai_turn set status='CANCELLED' where job_id=? and status in ('QUEUED','RUNNING')",id);
        return get(id);
    }

    private ObjectNode queue(String id, int turn, String operation, ObjectNode body) {
        JsonNode context = body.path("context");
        require(context.isObject() && bytes(context.toString()).length < 63000,"上下文应为精简 JSON 对象");
        context.fieldNames().forEachRemaining(k -> require(CONTEXT.contains(k),"存在未许可的证据字段"));
        require(!PRIVATE.matcher(context.toString()).find(),"请先脱敏页面信息");
        for (var candidate : context.path("candidates"))
            require(candidate.equals(only(candidate,"ref","name","cardinality")), "候选仅允许匿名引用和范围");
        for (var step : context.path("steps"))
            require(step.equals(only(step,"action","intent")), "动作仅允许类型与脱敏意图");
        var hash = sha(context);
        var request = obj().put("jobId",id).put("turn",turn).put("operation",operation)
            .put("contractVersion",1).put("inputHash",hex(hash));
        request.set("context",context);
        db.write("insert into ai_turn(job_id,turn_no,input_hash,status,tool_call_id) values(?,?,?,'QUEUED',?)",
            id,turn,hash,body.path("toolCallId").asText(null));
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCommit() {
                try { executor.execute(() -> invoke(id,turn,request)); }
                catch (RejectedExecutionException e) {
                    CompletableFuture.runAsync(() -> save(id,turn,null,"AI_BUSY",0));
                }
            }
        });
        return get(id);
    }

    private boolean stale(ObjectNode job) {
        if (job.hasNonNull("draftId")) {
            var draft = db.one("select * from draft where id=?",key(job,"draftId"));
            return !draft.get("draftRevision").equals(job.get("draftRevision")) || !"EDITING".equals(key(draft,"status"));
        }
        if (job.hasNonNull("runId")) {
            try { repairs.eligible(key(job,"runId")); }
            catch (Problem p) { return true; }
        }
        return false;
    }

    private void invoke(String id, int turn, ObjectNode request) {
        var acquired = transactions.execute(tx -> {
            db.lockControl();
            if (db.write("update ai_job set status='RUNNING' where id=? and turn=? and status='QUEUED'", id,turn) != 1) return false;
            db.write("update ai_turn set status='RUNNING' where job_id=? and turn_no=?",id,turn);
            return true;
        });
        if (!Boolean.TRUE.equals(acquired)) return;
        long start = System.nanoTime();
        ObjectNode output = null;
        String error = null;
        try {
            var raw = agent.turn(request);
            String kind = text(raw,"kind",32);
            var supported = switch (key(request,"operation")) {
                case "suggestIntent" -> Set.of("intent","clarify");
                case "assessPath" -> Set.of("riskReport");
                case "compileIntent" -> Set.of("candidates","noProposal","clarify","requestContext","previewCandidate");
                default -> Set.of("repairProposal","noProposal","clarify","requestContext","previewCandidate");
            };
            require(supported.contains(kind),"分析类型不匹配");
            Set<String> accepted = new HashSet<>();
            for (var candidate : raw.path("candidates")) {
                var fields = only(candidate,"name","ref","cardinality");
                boolean valid = false;
                for (var ref : request.at("/context/candidates")) if (fields.equals(ref)) valid = true;
                require(valid && accepted.add(key(fields,"ref")) &&
                    only(candidate,"name","ref","cardinality","explanation").equals(candidate),"候选不在当前引用中");
            }
            output = only(raw,"kind","intent","suggestions","candidates","risks","question","mode","toolCallId",
                "promptVersion","model","usage","operation","jobId","turn","inputHash","contractVersion");
        } catch (Problem e) { error = e.code; }
        catch (Exception e) { error = "INVALID_AI_RESPONSE"; }
        save(id,turn,output,error,(System.nanoTime()-start)/1_000_000);
    }

    private void save(String id, int turn, ObjectNode result, String error, long duration) {
        transactions.executeWithoutResult(tx -> {
            db.lockControl();
            var job = get(id);
            if (job.get("turn").asInt() != turn || !Set.of("RUNNING","QUEUED").contains(key(job,"status"))) return;
            String status = stale(job) ? "STALE" : error != null ? "FAILED" : switch (key(result,"kind")) {
                case "clarify","requestContext" -> "WAITING_USER";
                case "previewCandidate" -> "WAITING_PREVIEW";
                default -> "COMPLETED";
            };
            var audit = result == null ? obj() : only(result,"kind","mode","promptVersion","model","usage");
            audit.put("durationMs",duration);
            db.write("update ai_turn set status=?,audit_json=? where job_id=? and turn_no=?",status,audit.toString(),id,turn);
            db.write("update ai_job set status=?,error_code=?,result_json=?,updated_at=? where id=? and turn=?",
                status,error,result == null || status.equals("STALE") ? null : result.toString(),db.now(),id,turn);
        });
    }
}
