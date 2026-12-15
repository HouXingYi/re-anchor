package io.reanchor.server.infra;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

class StoreTest {
    @Test
    void mapsDatabaseAliasesToStableApiFields() {
        var source = new DriverManagerDataSource("jdbc:h2:mem:;MODE=MySQL", "sa", "");
        var store = new Store(new JdbcTemplate(source), Clock.systemUTC());
        var sql =
                """
                select 'target-1' as TARGET_ID, 3 as active_rev, 7 as x_id,
                       0 as enabled,
                       '{"missing_units":[]}' as raw_diff_json,
                       null as proof_json, 'READY' as state
                """;
        var expected =
                """
                {"targetId":"target-1","activeRev":3,"xId":7,"enabled":false,
                 "rawDiff":{"missing_units":[]},"proof":null,"state":"READY"}
                """;
        assertThat(store.one(sql)).isEqualTo(Json.parse(expected));
    }
}
