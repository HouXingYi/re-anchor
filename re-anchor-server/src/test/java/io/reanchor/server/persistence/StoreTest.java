package io.reanchor.server.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import io.reanchor.server.common.json.Json;
import java.time.Clock;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * 【单元测试 / 持久化映射】验证 {@link Store} 将数据库结果集列别名自动映射为稳定 API JSON 字段的规则。
 *
 * <p>基于内存 H2（MySQL 兼容模式）运行，不依赖外部数据库进程。
 */
class StoreTest {
    /**
     * 验证核心列映射契约：
     * <ul>
     *   <li>大小写混合的下划线别名（如 {@code TARGET_ID}、{@code active_rev}、{@code x_id}）统一转为小驼峰；</li>
     *   <li>{@code enabled} 整型 {@code 0} 显式映射为布尔 {@code false}；</li>
     *   <li>{@code *_json} 列剥离后缀并反序列化为嵌套对象，{@code null} 保持 JSON {@code null}。</li>
     * </ul>
     */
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
