package io.reanchor.server.ai;

import static io.reanchor.server.infra.Json.key;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;
import static io.reanchor.server.infra.Problem.revision;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.healing.Repairs;
import io.reanchor.server.infra.Problem;
import io.reanchor.server.infra.Store;
import org.springframework.stereotype.Service;

/** Recheck the same draft revision or failed run before continuing and before persisting a reply. */
@Service
class JobBaseline {
    private final Store db;
    private final Repairs repairs;

    JobBaseline(Store db, Repairs repairs) {
        this.db = db;
        this.repairs = repairs;
    }

    Integer validate(String operation, String draft, String runId, ObjectNode body) {
        Integer version = null;
        if (draft != null) {
            var current = db.one("select * from draft where id=?", draft);
            check("EDITING".equals(current.get("status").asText()), "AI_STALE", "草稿已失效");
            version = current.get("draftRevision").asInt();
            if (body.has("draftRevision")) revision(body.get("draftRevision").asInt(), version);
        }
        if (operation.equals("repair")) {
            require(runId != null, "修复分析必须绑定失败运行");
            repairs.eligible(runId);
        } else require(runId == null, "只有修复分析需要关联运行");
        return version;
    }

    boolean stale(ObjectNode job) {
        if (job.hasNonNull("draftId")) {
            var draft = db.one("select * from draft where id=?", key(job, "draftId"));
            return !draft.get("draftRevision").equals(job.get("draftRevision"))
                    || !"EDITING".equals(key(draft, "status"));
        }
        if (job.hasNonNull("runId")) {
            try {
                repairs.eligible(key(job, "runId"));
            } catch (Problem p) {
                return true;
            }
        }
        return false;
    }
}
