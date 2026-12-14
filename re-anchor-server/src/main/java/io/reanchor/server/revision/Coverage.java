package io.reanchor.server.revision;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.HashSet;

/** The browser evaluates membership. Reject duplicate or missing units in supplied coverage evidence. */
public final class Coverage {
    private Coverage() {}

    public static boolean consistent(JsonNode verification, int hits) {
        if (!verification.hasNonNull("unitCount")) return true;
        var covered = verification.path("coveredUnits");
        if (verification.get("unitCount").asInt() != hits || covered.size() != hits) return false;
        var distinct = new HashSet<String>();
        covered.forEach(unit -> distinct.add(unit.asText()));
        return distinct.size() == hits;
    }
}
