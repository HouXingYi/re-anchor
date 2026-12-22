package io.reanchor.server.persistence;

import static io.reanchor.server.common.json.Json.array;
import static io.reanchor.server.common.json.Json.hex;
import static io.reanchor.server.common.json.Json.obj;
import static io.reanchor.server.common.json.Json.parse;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.JdbcUtils;
import org.springframework.stereotype.Repository;
import org.springframework.util.StringUtils;

/**
 * 【持久化基础层 / Repository】基于 Spring {@link JdbcTemplate} 的轻量级原生 SQL 数据访问封装。
 *
 * <p>为什么本项目选择 {@code JdbcTemplate} 而不是 JPA/Hibernate 等重型 ORM？
 * <ul>
 *   <li>SQL 语义完全显式可见，易于精准控制 {@code SELECT ... FOR UPDATE} 行锁、级联删除、JOIN 鉴权与冷热表分离；</li>
 *   <li>所有查询参数均通过预编译占位符（{@code ?}）绑定，由数据库驱动安全转义，从根源杜绝 SQL 注入；</li>
 *   <li>通过 {@link #row(ResultSet, int)} 统一把数据库蛇形列名（{@code snake_case}）转换为 API 小驼峰字段（{@code camelCase}），
 *       并自动展开 {@code *_json} 列，省去了为每张表手写 Entity 与 RowMapper 的样板代码。</li>
 * </ul>
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游调用方：{@link Commands}、{@code Sessions} 以及各业务层的 Controller / Service；</li>
 *   <li>下游依赖：Spring Boot 自动配置的 {@link JdbcTemplate}（底层由 HikariCP 连接池驱动）与全局 UTC {@link Clock}。</li>
 * </ul>
 */
@Repository
public class Store {
    private final JdbcTemplate db;
    private final Clock clock;

    public Store(JdbcTemplate db, Clock clock) {
        this.db = db;
        this.clock = clock;
    }

    /** 返回当前 UTC 瞬时时间（来自注入的 {@link Clock}，便于测试替换）。 */
    public Instant instant() {
        return clock.instant();
    }

    /** 返回可直接作为 JDBC 参数绑定的当前 UTC {@link Timestamp}。 */
    public Timestamp now() {
        return Timestamp.from(instant());
    }

    /** 执行 INSERT / UPDATE / DELETE 写语句，返回受影响的行数。 */
    public int write(String sql, Object... args) {
        return db.update(sql, args);
    }

    /**
     * 查询单行记录；若不存在直接抛出 {@code 404 NOT_FOUND}（{@link Problem#missing()}）。
     * 常用于“查资源并校验归属权”，未命中时立刻中断流程。
     */
    public ObjectNode one(String sql, Object... args) {
        return maybe(sql, args).orElseThrow(Problem::missing);
    }

    /** 查询至多一行记录，不存在时返回 {@link Optional#empty()}（不抛异常）。 */
    public Optional<ObjectNode> maybe(String sql, Object... args) {
        return rows(sql, args).stream().findFirst();
    }

    /** 执行查询并将每行结果映射为 {@link ObjectNode} 列表。 */
    public List<ObjectNode> rows(String sql, Object... args) {
        return db.query(sql, this::row, args);
    }

    /** 执行查询并将所有结果行直接打包为 Jackson {@link ArrayNode}，方便直接组装 JSON 响应。 */
    public ArrayNode list(String sql, Object... args) {
        return array().addAll(rows(sql, args));
    }

    /**
     * 获取全局单行写锁（{@code policy_write_lock} 表中固定的 {@code id = 1} 行，加 {@code FOR UPDATE} 排他行锁）。
     *
     * <p>为什么需要这样一张只有一行的锁表？
     * 当资源尚不存在（例如 {@code AccountApi.login} 中首次用新昵称注册账号，{@code app_user} 里还没有这一行）时，
     * 无法针对某条具体的用户行加锁；此时在事务内锁住这张固定的单行记录，即可把极短暂的注册临界区串行化，
     * 避免并发注册同一昵称触发唯一约束冲突。已有账号的日常写入则锁各自的 {@code app_user} 行（见 {@link Commands}），互不阻塞。
     */
    public void lockWrites() {
        one("select id from policy_write_lock where id=1 for update");
    }

    /**
     * 通用结果集行映射器：将 JDBC {@link ResultSet} 的当前行转换为 API 响应友好的 {@link ObjectNode}。
     *
     * <p>内置映射约定（见 {@code StoreTest} 单元测试验证）：
     * <ol>
     *   <li>列名先统一转小写（兼容 H2 默认大写别名与 MySQL 小写列名），再转为小驼峰属性名；</li>
     *   <li>以 {@code _json} 结尾的列自动剥离后缀并解析为嵌套 JSON 对象/数组（例如 {@code fingerprint_json} → {@code fingerprint}）；</li>
     *   <li>{@code enabled} 列显式按布尔读取（兼容 MySQL {@code BOOLEAN} 底层存为 {@code TINYINT(1)} 的差异）；</li>
     *   <li>其余标量按 SQL 类型分别映射（详见 {@link #putScalar}）。</li>
     * </ol>
     */
    private ObjectNode row(ResultSet rs, int index) throws SQLException {
        ObjectNode out = obj();
        var metadata = rs.getMetaData();
        for (int column = 1; column <= metadata.getColumnCount(); ++column) {
            String label = metadata.getColumnLabel(column).toLowerCase(Locale.ROOT);
            String field = propertyName(label);
            if (rs.getObject(column) == null) out.putNull(field);
            else if (label.endsWith("_json")) out.set(field, parse(rs.getString(column)));
            else if (field.equals("enabled") || field.equals("blockPage")) out.put(field, rs.getBoolean(column));
            else putScalar(out, field, rs, column, metadata.getColumnType(column));
        }
        return out;
    }

    /** 将数据库列别名（如 {@code raw_diff_json} / {@code target_id}）转为 API 小驼峰字段名（{@code rawDiff} / {@code targetId}）。 */
    private static String propertyName(String label) {
        if (label.endsWith("_json")) label = label.substring(0, label.length() - "_json".length());
        return StringUtils.uncapitalize(JdbcUtils.convertUnderscoreNameToPropertyName(label));
    }

    /** 按 JDBC SQL 类型将非空标量列写入 JSON 字段（二进制转十六进制、时间戳转 ISO-8601 UTC 字符串等）。 */
    private static void putScalar(ObjectNode out, String field, ResultSet rs, int column, int type)
            throws SQLException {
        switch (type) {
            case Types.BINARY, Types.VARBINARY -> out.put(field, hex(rs.getBytes(column)));
            case Types.INTEGER, Types.SMALLINT, Types.TINYINT -> out.put(field, rs.getInt(column));
            case Types.BIGINT -> out.put(field, rs.getLong(column));
            case Types.TIMESTAMP -> out.put(
                    field, rs.getTimestamp(column).toInstant().toString());
            case Types.BOOLEAN, Types.BIT -> out.put(field, rs.getBoolean(column));
            default -> out.put(field, rs.getString(column));
        }
    }
}
