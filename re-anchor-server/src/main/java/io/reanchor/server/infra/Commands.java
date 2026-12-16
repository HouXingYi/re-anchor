package io.reanchor.server.infra;

import static io.reanchor.server.infra.Json.bytes;
import static io.reanchor.server.infra.Json.hex;
import static io.reanchor.server.infra.Json.inspect;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.sha;
import static io.reanchor.server.infra.Problem.check;
import static io.reanchor.server.infra.Problem.require;

import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.function.Supplier;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Mutations lock the account row before checking the receipt. Independent users can write concurrently.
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

    @Transactional
    public ObjectNode run(String operation, ObjectNode input, Supplier<ObjectNode> action) {
        require(bytes(input.toString()).length <= HttpBoundary.MAX_REQUEST_BYTES, "请求体超过 16 MiB");
        inspect(input, 0);
        var token = bytes(request.getHeader(HttpBoundary.IDEMPOTENCY_KEY));
        var canonical = obj().put("path", request.getRequestURI()).put("query", request.getQueryString());
        canonical.set("body", input);
        var hash = sha(canonical);
        var owner = sessions.owner();
        store.one("select id from app_user where id=? for update", owner);
        var prior = store.maybe(
                "select * from command_receipt where owner_id=? and operation=? and idempotency_key=?",
                owner,
                operation,
                token);
        if (prior.isPresent()) {
            check(prior.get().path("requestHash").asText().equals(hex(hash)), "IDEMPOTENCY_CONFLICT", "同一幂等键不能提交不同参数");
            return duplicate((ObjectNode) prior.get().get("response"));
        }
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

    private ObjectNode duplicate(ObjectNode response) {
        return response.put("duplicate", true);
    }
}
