package io.reanchor.server.infra;

import com.fasterxml.jackson.databind.node.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import java.sql.*;
import java.time.*;
import java.util.*;

import static io.reanchor.server.infra.Json.*;

@Repository
public class Store {
    private final JdbcTemplate db;
    private final Clock clock;
    public Store(JdbcTemplate db, Clock clock) { this.db = db; this.clock = clock; }

    public Instant instant() { return clock.instant(); }
    public Timestamp now() { return Timestamp.from(instant()); }
    public int write(String sql, Object... args) { return db.update(sql, args); }
    public ObjectNode one(String sql, Object... args) {
        return maybe(sql, args).orElseThrow(Problem::missing);
    }
    public Optional<ObjectNode> maybe(String sql, Object... args) {
        return rows(sql, args).stream().findFirst();
    }
    public List<ObjectNode> rows(String sql, Object... args) { return db.query(sql, this::row, args); }
    public ArrayNode list(String sql, Object... args) { return array().addAll(rows(sql, args)); }
    public ObjectNode lockControl() { return one("select * from browser_control where id=1 for update"); }
    public ObjectNode control() { return one("select * from browser_control where id=1"); }

    private ObjectNode row(ResultSet rs, int index) throws SQLException {
        ObjectNode out = obj();
        var md = rs.getMetaData();
        for (int i = 1; i <= md.getColumnCount(); ++i) {
            String name = md.getColumnLabel(i).toLowerCase(Locale.ROOT);
            boolean json = name.endsWith("_json");
            if (json) name = name.substring(0, name.length() - 5);
            String[] parts = name.split("_");
            StringBuilder field = new StringBuilder(parts[0]);
            for (int j = 1; j < parts.length; j++) {
                field.append(Character.toUpperCase(parts[j].charAt(0))).append(parts[j].substring(1));
            }
            String k = field.toString();
            if (rs.getObject(i) == null) out.putNull(k);
            else if (json) out.set(k, parse(rs.getString(i)));
            else if (k.equals("targetChecked") || k.equals("enabled")) out.put(k, rs.getBoolean(i));
            else switch (md.getColumnType(i)) {
                case Types.BINARY, Types.VARBINARY -> out.put(k, hex(rs.getBytes(i)));
                case Types.INTEGER, Types.SMALLINT, Types.TINYINT -> out.put(k, rs.getInt(i));
                case Types.BIGINT -> out.put(k, rs.getLong(i));
                case Types.TIMESTAMP -> out.put(k, rs.getTimestamp(i).toInstant().toString());
                case Types.BOOLEAN, Types.BIT -> out.put(k, rs.getBoolean(i));
                default -> out.put(k, rs.getString(i));
            }
        }
        return out;
    }
}
