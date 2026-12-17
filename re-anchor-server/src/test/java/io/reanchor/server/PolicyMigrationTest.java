package io.reanchor.server;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * 【数据库迁移回归测试】在内存 H2（MySQL 兼容模式）中按版本分段演练 Flyway {@code V1 -> V4 -> V5 -> V7 -> V8(latest)} 升级路径。
 *
 * <p>核心验证点：
 * <ol>
 *   <li>升级至 V5 时一次性清理录屏时代的旧表和旧数据；</li>
 *   <li>继续升级至 V6/V7/V8 时，V5 之后新建的策略、回执与实验样本完整保留并自动归属到 {@code local} 默认账号，
 *       且为老用户补齐默认示例书签、初始化 {@code workspace_id = NULL}；</li>
 *   <li>重复执行 {@code migrate()} 具备幂等性（不再重复运行任何迁移，已有策略完好无损）。</li>
 * </ol>
 */
class PolicyMigrationTest {
    @Test
    void theResetOnlyRunsWhenUpgradingToPolicies() {
        var source = new DriverManagerDataSource(
                "jdbc:h2:mem:policy_upgrade;MODE=MySQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1", "sa", "");
        var migrations = Flyway.configure()
                .dataSource(source)
                .placeholders(Map.of("identifierType", "VARCHAR(96)", "jsonType", "VARCHAR(16777216)"));
        // 阶段 1：先迁移到 V4 并构造旧架构（录屏时代）的脏数据
        migrations.target("4").load().migrate();
        var db = new JdbcTemplate(source);
        db.update("insert into environment values('legacy','old','partition','ACTIVE')");
        db.update("insert into task values('old','legacy','test',1,'ACTIVE',current_timestamp)");
        db.update("insert into schedule values('old','monthly','UTC','01',1,current_timestamp,true)");
        db.update("insert into path_revision values('path','legacy','{}',?)", new byte[32]);
        db.update("insert into revision values('old',1,null,'path','x','{}',null,null,'PUBLISH',current_timestamp)");
        db.update(
                """
            insert into replay_run(id,task_id,env_id,revision,client_instance_id,workspace_epoch,
            run_trigger,status,target_checked,started_at,snapshot_json)
            values('stuck','old','legacy',1,'client',1,'manual','RUNNING',false,current_timestamp,'{}')
            """);
        db.update("update browser_control set active_run='stuck' where id=1");

        // 阶段 2：升级到 V5，验证旧数据与废弃表被彻底清理
        var current = migrations.target("5").load();
        current.migrate();
        assertThat(db.queryForObject("select count(*) from environment", Integer.class))
                .isZero();
        for (String removed : new String[] {
            "replay_run",
            "browser_control",
            "task",
            "schedule",
            "grant_record",
            "revision",
            "run_step",
            "repair",
            "ai_job"
        })
            assertThat(db.queryForObject(
                            "select count(*) from information_schema.tables where table_name=?",
                            Integer.class,
                            removed))
                    .isZero();

        // 阶段 3：在 V5 下写入新策略数据，再升级经 V7 到最新 V8，验证存量数据平稳迁移到 local 账号且幂等
        db.update("insert into environment values('new','new','partition','ACTIVE')");
        db.update("insert into access_policy(id,env_id,name) values('policy','new','Policy')");
        db.update(
                "insert into command_receipt values('operation',?,?, '{}',current_timestamp)",
                new byte[16],
                new byte[32]);
        migrations.target("7").load().migrate();
        db.update(
                """
                insert into lab_sample(id,env_id,name,source,mask,fingerprint_json,snapshot_json,created_at)
                values('sample','new','Original case','snapshot','overlay','{}','{}',current_timestamp)
                """);
        db.update(
                """
                insert into lab_report(id,env_id,sdk_version,results_json,created_at)
                values('report','new','1','[]',current_timestamp)
                """);
        var latest = migrations.target("latest").load();
        latest.migrate();
        assertThat(db.queryForObject("select owner_id from environment where id='new'", String.class))
                .isEqualTo("local");
        assertThat(db.queryForObject("select owner_id from command_receipt", String.class))
                .isEqualTo("local");
        assertThat(db.queryForObject("select name from bookmark where owner_id='local'", String.class))
                .isEqualTo("B 站 · 科普视频");
        assertThat(db.queryForObject("select workspace_id from app_user where id='local'", String.class))
                .isNull();
        assertThat(db.queryForObject("select env_id from lab_sample where id='sample'", String.class))
                .isEqualTo("new");
        assertThat(db.queryForObject("select env_id from lab_report where id='report'", String.class))
                .isEqualTo("new");
        assertThat(latest.migrate().migrationsExecuted).isZero();
        assertThat(db.queryForObject("select count(*) from access_policy", Integer.class))
                .isEqualTo(1);
    }
}
