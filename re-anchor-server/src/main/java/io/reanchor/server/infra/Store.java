package io.reanchor.server.infra;

import static io.reanchor.server.infra.Json.array;
import static io.reanchor.server.infra.Json.hex;
import static io.reanchor.server.infra.Json.obj;
import static io.reanchor.server.infra.Json.parse;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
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
import org.springframework.stereotype.Repository;

@Repository
public class Store {
    private final JdbcTemplate db;
    private final Clock clock;

    public Store(JdbcTemplate db, Clock clock) {
        this.db = db;
        this.clock = clock;
    }

    public Instant instant() {
        return clock.instant();
    }

    public Timestamp now() {
        return Timestamp.from(instant());
    }

    public int write(String sql, Object... args) {
        return db.update(sql, args);
    }

    public ObjectNode one(String sql, Object... args) {
        return maybe(sql, args).orElseThrow(Problem::missing);
    }

    public Optional<ObjectNode> maybe(String sql, Object... args) {
        return rows(sql, args).stream().findFirst();
    }

    public List<ObjectNode> rows(String sql, Object... args) {
        return db.query(sql, this::row, args);
    }

    public ArrayNode list(String sql, Object... args) {
        return array().addAll(rows(sql, args));
    }

    public ObjectNode lockControl() {
        return one("select * from browser_control where id=1 for update");
    }

    public ObjectNode control() {
        return one("select * from browser_control where id=1");
    }

    private ObjectNode row(ResultSet rs, int index) throws SQLException {
        ObjectNode out = obj();
        var metadata = rs.getMetaData();
        for (int column = 1; column <= metadata.getColumnCount(); ++column) {
            String label = metadata.getColumnLabel(column).toLowerCase(Locale.ROOT);
            String field = propertyName(label);
            if (rs.getObject(column) == null) out.putNull(field);
            else if (label.endsWith("_json")) out.set(field, parse(rs.getString(column)));
            else if (field.equals("targetChecked") || field.equals("enabled")) out.put(field, rs.getBoolean(column));
            else putScalar(out, field, rs, column, metadata.getColumnType(column));
        }
        return out;
    }

    private static String propertyName(String label) {
        if (label.endsWith("_json")) label = label.substring(0, label.length() - "_json".length());
        String[] parts = label.split("_");
        StringBuilder field = new StringBuilder(parts[0]);
        for (int i = 1; i < parts.length; i++) {
            field.append(Character.toUpperCase(parts[i].charAt(0))).append(parts[i].substring(1));
        }
        return field.toString();
    }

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
