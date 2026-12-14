package io.reanchor.server.testcase;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.infra.Commands;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
public class CaseApi {
    private final Commands commands;
    private final Cases cases;
    private final Suites suites;

    public CaseApi(Commands commands, Cases cases, Suites suites) {
        this.suites = suites;
        this.commands = commands;
        this.cases = cases;
    }

    @GetMapping("/cases")
    public ArrayNode list() {
        return cases.cases();
    }

    @GetMapping("/cases/{id}")
    public ObjectNode get(@PathVariable String id) {
        return cases.details(id);
    }

    @PostMapping("/cases")
    public ObjectNode create(@RequestBody ObjectNode body) {
        return commands.run("createCase", body, () -> cases.create(null, body));
    }

    @PostMapping("/cases/{id}/versions")
    public ObjectNode version(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("createCaseVersion", body, () -> cases.create(id, body));
    }

    @GetMapping("/suites")
    public ArrayNode history() {
        return suites.history();
    }

    @GetMapping("/suites/{id}")
    public ObjectNode details(@PathVariable String id) {
        return suites.suite(id, true);
    }

    @PostMapping("/suites")
    public ObjectNode suite(@RequestBody ObjectNode body) {
        return commands.run("createSuite", body, () -> suites.start(body));
    }

    @PostMapping("/suites/{id}/results")
    public ObjectNode result(@PathVariable String id, @RequestBody ObjectNode body) {
        return commands.run("submitResult", body, () -> suites.report(id, body));
    }
}
