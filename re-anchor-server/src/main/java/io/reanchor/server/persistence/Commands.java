package io.reanchor.server.persistence;

import static io.reanchor.server.common.exception.Problem.check;
import static io.reanchor.server.common.exception.Problem.require;
import static io.reanchor.server.common.json.Json.bytes;
import static io.reanchor.server.common.json.Json.hex;
import static io.reanchor.server.common.json.Json.inspect;
import static io.reanchor.server.common.json.Json.obj;
import static io.reanchor.server.common.json.Json.sha;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.web.HttpBoundary;
import io.reanchor.server.common.web.Sessions;
import jakarta.servlet.http.HttpServletRequest;
import java.util.function.Supplier;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 【事务与幂等执行引擎 / Service】所有业务写命令（Mutation）的统一事务包装器，
 * 负责在一次<strong>短数据库事务</strong>内完成“输入安检 → 账号行锁 → 幂等校验 → 执行业务写入 → 持久化幂等回执”。
 *
 * <p>给前端工程师的核心后端原理拆解（为什么这套流程要这么设计）：
 * <ol>
 *   <li><strong>为什么在查幂等表之前先对 {@code app_user} 加 {@code FOR UPDATE} 行锁？</strong>
 *       如果客户端因超时发起并发重试，两个携带相同 {@code Idempotency-Key} 的请求可能在同一毫秒到达。
 *       若不加锁，两者会同时查到“尚无回执”，然后都去执行业务写入导致重复创建数据。
 *       通过对当前账号行 {@code app_user(id = owner)} 加排他行锁，同一用户的并发写请求会自动排队串行化，
 *       第二个请求等到第一个事务提交后再查回执表，就能直接命中回执并返回 {@code duplicate: true}；
 *       与此同时，<strong>不同用户的账号行互不冲突，可以完全并行写入</strong>，兼顾正确性与并发吞吐。</li>
 *   <li><strong>为什么要把幂等检查、业务写入、回执落库放在同一个短 {@code @Transactional} 事务里？</strong>
 *       保证原子性（All or Nothing）：只要业务回调 {@code action} 中途抛出任何 {@code Problem}（RuntimeException），
 *       所有 SQL 修改都会回滚，既不会留下半成品数据，也不会写入错误回执；同时绝对禁止在此事务中调用外部 AI 网络接口
 *       （耗时 90 秒会占死数据库连接池，因此 {@code AnalysisApi} 刻意不走 {@code Commands}）。</li>
 *   <li><strong>为什么对请求计算 JCS 规范化哈希（{@code request_hash}）？</strong>
 *       防止客户端误用同一个 {@code Idempotency-Key} 提交不同参数：如果键相同但请求路径/查询串/请求体语义不同，
 *       哈希比对失败，立即抛出 {@code 409 IDEMPOTENCY_CONFLICT} 保护数据一致性。</li>
 * </ol>
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：{@code PolicyApi}、{@code BookmarkApi} 的所有写接口；</li>
 *   <li>下游依赖：{@link Store}（数据库操作）、{@link Sessions}（当前用户 ID）、{@link HttpServletRequest}（URI/查询串/幂等头）。</li>
 * </ul>
 */
@Service
public class Commands {
    private final Store store;
    private final HttpServletRequest request;
    private final Sessions sessions;

    public Commands(Store store, HttpServletRequest request, Sessions sessions) {
        this.sessions = sessions;
        this.store = store;
        this.request = request;
    }

    /**
     * 在短数据库事务内幂等地执行一项写命令。
     *
     * @param operation 稳定操作名（如 {@code "capture.save"}、{@code "policy.create"}），与 {@code (owner_id, idempotency_key)} 构成幂等联合主键
     * @param input     参与安全检查与请求摘要计算的输入 JSON 对象
     * @param action    实际的业务写入逻辑（仅在首次非重放请求时执行一次）
     * @return 首次执行返回业务结果；幂等重放时返回之前持久化的响应并附加 {@code "duplicate": true}
     */
    @Transactional
    public ObjectNode run(String operation, ObjectNode input, Supplier<ObjectNode> action) {
        // 1. 兜底校验体积上限（防止 chunked 传输绕过 Filter 层的 Content-Length 检查）并执行输入安全审查
        require(bytes(input.toString()).length <= HttpBoundary.MAX_REQUEST_BYTES, "请求体超过 16 MiB");
        inspect(input, 0);

        // 2. 提取幂等键并计算规范化请求指纹（覆盖 path + query + body，经 RFC 8785 JCS 排序后取 SHA-256）
        var token = bytes(request.getHeader(HttpBoundary.IDEMPOTENCY_KEY));
        var canonical = obj().put("path", request.getRequestURI()).put("query", request.getQueryString());
        canonical.set("body", input);
        var hash = sha(canonical);

        // 3. 按当前登录账号加行级排他锁：串行化该用户的并发写与重试，同时不阻塞其他账号的并发请求
        var owner = sessions.owner();
        store.one("select id from app_user where id=? for update", owner);

        // 4. 查询幂等回执表：若命中则比对请求哈希，一致则直接重放历史响应，不一致则报错拒绝
        var prior = store.maybe(
                "select * from command_receipt where owner_id=? and operation=? and idempotency_key=?",
                owner,
                operation,
                token);
        if (prior.isPresent()) {
            check(prior.get().path("requestHash").asText().equals(hex(hash)), "IDEMPOTENCY_CONFLICT", "同一幂等键不能提交不同参数");
            return duplicate((ObjectNode) prior.get().get("response"));
        }

        // 5. 首次执行业务写入，并在同一事务中写入幂等回执；任一步抛异常都会触发整个事务自动回滚
        var result = action.get();
        store.write(
                "insert into command_receipt(owner_id,operation,idempotency_key,request_hash,response_json,created_at) values(?,?,?,?,?,?)",
                owner,
                operation,
                token,
                hash,
                result.toString(),
                store.now());
        return result;
    }

    /** 在重放的历史响应对象上附加 {@code duplicate: true} 标记，便于客户端区分首次成功与重试命中。 */
    private ObjectNode duplicate(ObjectNode response) {
        return response.put("duplicate", true);
    }
}
