package io.reanchor.server.testcase;

import com.fasterxml.jackson.databind.node.*;
import io.reanchor.server.infra.Commands;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class CaseApi {
    private final Commands commands;
    private final Cases cases;
    public CaseApi(Commands commands, Cases cases) { this.commands = commands; this.cases = cases; }
    @GetMapping("/cases")
    public ArrayNode list() { return cases.cases(); }
    @GetMapping("/cases/{id}")
    public ObjectNode get(@PathVariable String id) { return cases.details(id); }
    @PostMapping("/cases")
    public ObjectNode create(@RequestBody ObjectNode b) { return commands.run("createCase",b, () -> cases.create(null,b)); }
    @PostMapping("/cases/{id}/versions")
    public ObjectNode version(@PathVariable String id, @RequestBody ObjectNode b) {
        return commands.run("createCaseVersion",b, () -> cases.create(id,b));
    }
    @GetMapping("/suites")
    public ArrayNode history() { return cases.history(); }
    @GetMapping("/suites/{id}")
    public ObjectNode details(@PathVariable String id) { return cases.suite(id,true); }
    @PostMapping("/suites")
    public ObjectNode suite(@RequestBody ObjectNode b) { return commands.run("createSuite",b, () -> cases.start(b)); }
    @PostMapping("/suites/{id}/results")
    public ObjectNode result(@PathVariable String id,@RequestBody ObjectNode b) {
        return commands.run("submitResult",b, () -> cases.report(id,b));
    }
}
