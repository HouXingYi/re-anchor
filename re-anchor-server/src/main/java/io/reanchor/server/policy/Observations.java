package io.reanchor.server.policy;

import static io.reanchor.server.infra.Json.*;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Store;
import java.util.List;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/**
 * Each eligible exposure (one page visit or one region opening) has a stable opportunity id.
 * Telemetry uses that key instead of recording a second command receipt for every DOM event.
 */
@RestController
@RequestMapping("/api/v1")
public class Observations {
    private static final int WINDOW = 10;
    private static final int STREAK = 3;
    private final Store db;

    public Observations(Store db) {
        this.db = db;
    }

    @Transactional
    @PostMapping("/observations")
    public ObjectNode record(@RequestBody ObjectNode data) {
        String id = key(data, "targetId");
        int revision = number(data, "revision", 1, Integer.MAX_VALUE);
        var token = bytes(text(data, "opportunityId", 128));
        require(token.length <= 128 && data.path("hit").isBoolean(), "统计机会或命中标记无效");
        boolean hit = yes(data, "hit");

        // A write cannot race a toggle, deletion or a confirmed repair of the target.
        var target = db.maybe(
                """
            select t.id,t.revision,t.appearance_json from protected_target t
            join url_rule r on t.rule_id=r.id join access_policy p on p.id=r.policy_id
            where t.id=? and t.revision=? and t.enabled=true and p.enabled=true for update
            """,
                id,
                revision);
        if (target.isEmpty()
                || "none".equals(target.get().at("/appearance/kind").asText())) return obj().put("recorded", false);

        var existing =
                db.maybe("select seq,hit from appearance_event where target_id=? and opportunity_id=?", id, token);
        if (existing.isPresent()) {
            if (!hit || existing.get().path("hit").asBoolean()) return obj().put("recorded", false);
            long seq = existing.get().path("seq").asLong();
            db.write("update appearance_event set hit=true where seq=?", seq);
            // A late hit invalidates a todo if this event was one of its three triggering misses.
            db.write("delete from healing_todo where target_id=? and ? between first_seq and opened_seq", id, seq);
        } else {
            db.write("insert into appearance_event(target_id,opportunity_id,hit) values(?,?,?)", id, token, hit);
        }

        var recent =
                db.rows("select seq,hit from appearance_event where target_id=? order by seq desc limit " + WINDOW, id);
        int score = Math.round(100f * recent.stream().filter(r -> yes(r, "hit")).count() / recent.size());
        db.write(
                """
            update protected_target set visits=visits+?, hits=hits+?, health=?,
              last_hit_at=case when ? then ? else last_hit_at end where id=?
            """,
                existing.isPresent() ? 0 : 1,
                hit ? 1 : 0,
                score,
                hit,
                db.now(),
                id);
        updateTodo(id, recent);
        return obj().put("recorded", true).put("health", score);
    }

    private void updateTodo(String target, List<ObjectNode> recent) {
        if (recent.size() < STREAK) return;
        var streak = recent.subList(0, STREAK);
        if (streak.stream().allMatch(r -> yes(r, "hit"))) {
            db.write("delete from healing_todo where target_id=?", target);
            return;
        }
        if (streak.stream().anyMatch(r -> yes(r, "hit"))) return;
        // An ignored notice stays dismissed during the same uninterrupted miss streak.
        if (recent.size() > STREAK && !yes(recent.get(STREAK), "hit")) return;
        if (db.maybe("select id from healing_todo where target_id=?", target).isPresent()) return;
        db.write(
                """
            insert into healing_todo(id,target_id,reason,first_seq,opened_seq) values(?,?,?,?,?)
            """,
                id(),
                target,
                "连续 3 次满足出现条件但未命中",
                streak.getLast().path("seq").asLong(),
                streak.getFirst().path("seq").asLong());
    }
}
