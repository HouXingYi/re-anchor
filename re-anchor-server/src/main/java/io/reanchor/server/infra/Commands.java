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
 * One desktop, one durable admission slot. Each short mutating transaction obtains the
 * same lock before checking its receipt. No remote calls occur inside this section.
 */
@Service
public class Commands {
    private final Store store;
    private final HttpServletRequest request;

    public Commands(Store store, HttpServletRequest request) {
        this.store = store;
        this.request = request;
    }

    @Transactional
    public ObjectNode run(String operation, ObjectNode input, Supplier<ObjectNode> action) {
        require(bytes(input.toString()).length <= HttpBoundary.MAX_REQUEST_BYTES, "请求体超过 2 MiB");
        inspect(input, 0);
        var token = bytes(request.getHeader(HttpBoundary.IDEMPOTENCY_KEY));
        var canonical = obj().put("path", request.getRequestURI()).put("query", request.getQueryString());
        canonical.set("body", input);
        var hash = sha(canonical);
        store.lockControl();
        var prior =
                store.maybe("select * from command_receipt where operation=? and idempotency_key=?", operation, token);
        if (prior.isPresent()) {
            check(prior.get().path("requestHash").asText().equals(hex(hash)), "IDEMPOTENCY_CONFLICT", "同一幂等键不能提交不同参数");
            return duplicate((ObjectNode) prior.get().get("response"));
        }
        var result = action.get();
        store.write(
                "insert into command_receipt(operation,idempotency_key,request_hash,response_json,created_at) values(?,?,?,?,?)",
                operation,
                token,
                hash,
                result.toString(),
                store.now());
        return result;
    }

    public ObjectNode lookup(String operation, String key) {
        return duplicate((ObjectNode) store.one(
                        "select response_json from command_receipt where operation=? and idempotency_key=?",
                        operation,
                        bytes(key))
                .get("response"));
    }

    private ObjectNode duplicate(ObjectNode response) {
        if (response.has("dispatchAllowed")) response.put("dispatchAllowed", false);
        return response.put("replayed", true);
    }
}
