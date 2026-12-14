package io.reanchor.server;

import static io.reanchor.server.infra.Json.bytes;
import static io.reanchor.server.infra.Json.parse;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

/** Loopback HTTP keeps the real client, serialization and job queue in each test. */
final class AgentStub implements AutoCloseable {
    private final HttpServer server;

    AgentStub() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/internal/v1/turns", this::reply);
        server.start();
    }

    String url() {
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    private void reply(HttpExchange exchange) throws IOException {
        try (exchange) {
            if (exchange.getRequestHeaders().containsKey("Upgrade")) {
                exchange.sendResponseHeaders(400, -1);
                return;
            }
            var response =
                    (ObjectNode) parse(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            String role = response.at("/context/role").asText("");
            response.remove("context");
            response.put("kind", "intent").put("intent", "本地建议").put("mode", "fixture");
            if ("unexpected".equals(role)) response.put("inputHash", "stale");
            if ("slow".equals(role)) {
                try {
                    Thread.sleep(300);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }
            var content = bytes(response.toString());
            exchange.sendResponseHeaders(200, content.length);
            exchange.getResponseBody().write(content);
        }
    }

    @Override
    public void close() {
        server.stop(0);
    }
}
