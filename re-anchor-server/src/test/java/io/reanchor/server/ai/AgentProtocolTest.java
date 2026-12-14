package io.reanchor.server.ai;

import static io.reanchor.server.infra.Json.obj;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Problem;
import org.junit.jupiter.api.Test;

class AgentProtocolTest {
    private static ObjectNode candidate(String reference) {
        return obj().put("ref", reference).put("name", "编辑").put("cardinality", "one");
    }

    private static ObjectNode request() {
        var context = obj();
        context.putArray("candidates").add(candidate("row-action"));
        return AgentProtocol.request("job-1", 1, "compileIntent", context);
    }

    @Test
    void acceptsOnlyKnownReferencesWithTheOriginalScope() {
        var answer = obj().put("kind", "candidates");
        var candidates = answer.putArray("candidates");
        var accepted = candidate("row-action").put("explanation", "按钮位于目标行");
        candidates.add(accepted);
        assertThat(AgentProtocol.response(request(), answer)).isEqualTo(answer);

        accepted.put("cardinality", "many");
        assertThatThrownBy(() -> AgentProtocol.response(request(), answer)).isInstanceOf(Problem.class);
        candidates.removeAll().add(candidate("unseen"));
        assertThatThrownBy(() -> AgentProtocol.response(request(), answer)).isInstanceOf(Problem.class);
    }

    @Test
    void rejectsRepeatedReferencesAndExecutableSelectors() {
        var answer = obj().put("kind", "candidates");
        var candidates = answer.putArray("candidates");
        candidates.add(candidate("row-action")).add(candidate("row-action"));
        assertThatThrownBy(() -> AgentProtocol.response(request(), answer)).isInstanceOf(Problem.class);
        candidates.removeAll().add(candidate("row-action").put("css", "button"));
        assertThatThrownBy(() -> AgentProtocol.response(request(), answer)).isInstanceOf(Problem.class);
    }

    @Test
    void refusesPrivateContextBeforeCallingAgent() {
        var rawPage = obj().put("name", "https://qa.example/private");
        assertThatThrownBy(() -> AgentProtocol.request("job-1", 1, "compileIntent", rawPage))
                .isInstanceOf(Problem.class);
        var context = obj();
        context.putArray("steps").add(obj().put("action", "input").put("value", "private"));
        assertThatThrownBy(() -> AgentProtocol.request("job-2", 1, "assessPath", context))
                .isInstanceOf(Problem.class);
    }
}
