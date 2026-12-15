-- One-time reset of the recording-era business data. Keep Flyway's migration history.
DROP TABLE IF EXISTS ai_turn;
DROP TABLE IF EXISTS ai_job;
DROP TABLE IF EXISTS case_result;
DROP TABLE IF EXISTS suite_run;
DROP TABLE IF EXISTS case_version;
DROP TABLE IF EXISTS test_case;
DROP TABLE IF EXISTS snapshot_blob;
DROP TABLE IF EXISTS repair;
DROP TABLE IF EXISTS run_step;
DROP TABLE IF EXISTS match_observation;
DROP TABLE IF EXISTS replay_run;
DROP TABLE IF EXISTS browser_control;
DROP TABLE IF EXISTS pending_run;
DROP TABLE IF EXISTS schedule;
DROP TABLE IF EXISTS grant_record;
DROP TABLE IF EXISTS revision;
DROP TABLE IF EXISTS evidence;
DROP TABLE IF EXISTS draft;
DROP TABLE IF EXISTS path_revision;
DROP TABLE IF EXISTS task;
DELETE FROM environment;
DELETE FROM command_receipt;

-- Serialise short desktop mutations and the associated idempotency receipt.
CREATE TABLE policy_write_lock (id INT PRIMARY KEY);
INSERT INTO policy_write_lock(id) VALUES (1);

CREATE TABLE access_policy (
    id ${identifierType} PRIMARY KEY,
    env_id ${identifierType} NOT NULL,
    name VARCHAR(160) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    FOREIGN KEY (env_id) REFERENCES environment(id)
);
CREATE TABLE url_rule (
    id ${identifierType} PRIMARY KEY,
    policy_id ${identifierType} NOT NULL,
    name VARCHAR(160) NOT NULL,
    pattern VARCHAR(4096) NOT NULL,
    FOREIGN KEY (policy_id) REFERENCES access_policy(id) ON DELETE CASCADE
);

CREATE TABLE protected_target (
    id ${identifierType} PRIMARY KEY,
    rule_id ${identifierType} NOT NULL,
    name VARCHAR(160) NOT NULL,
    enabled BOOLEAN NOT NULL,
    mask VARCHAR(16) NOT NULL,
    url TEXT NOT NULL,
    fingerprint_json ${jsonType} NOT NULL,
    appearance_json ${jsonType} NOT NULL,
    revision INT NOT NULL DEFAULT 1,
    hits BIGINT NOT NULL DEFAULT 0,
    visits BIGINT NOT NULL DEFAULT 0,
    health INT,
    last_hit_at DATETIME(3),
    FOREIGN KEY (rule_id) REFERENCES url_rule(id) ON DELETE CASCADE
);
-- Keep the large DOM and screenshots strictly outside the live policy listing.
CREATE TABLE target_snapshot (
    target_id ${identifierType} PRIMARY KEY,
    snapshot_json ${jsonType} NOT NULL,
    report_json ${jsonType},
    FOREIGN KEY (target_id) REFERENCES protected_target(id) ON DELETE CASCADE
);

CREATE TABLE appearance_event (
    seq BIGINT AUTO_INCREMENT PRIMARY KEY,
    target_id ${identifierType} NOT NULL,
    opportunity_id VARBINARY(128) NOT NULL,
    hit BOOLEAN NOT NULL,
    UNIQUE (target_id, opportunity_id),
    FOREIGN KEY (target_id) REFERENCES protected_target(id) ON DELETE CASCADE
);
CREATE INDEX appearance_window ON appearance_event(target_id, seq);
CREATE TABLE healing_todo (
    id ${identifierType} PRIMARY KEY,
    target_id ${identifierType} NOT NULL UNIQUE,
    reason VARCHAR(240) NOT NULL,
    first_seq BIGINT NOT NULL,
    opened_seq BIGINT NOT NULL,
    FOREIGN KEY (target_id) REFERENCES protected_target(id) ON DELETE CASCADE
);

-- Lab cases are independent copies, retained even if the target or its policy is removed.
CREATE TABLE lab_sample (
    id ${identifierType} PRIMARY KEY,
    env_id ${identifierType} NOT NULL,
    name VARCHAR(160) NOT NULL,
    source VARCHAR(16) NOT NULL,
    mask VARCHAR(16) NOT NULL,
    fingerprint_json ${jsonType} NOT NULL,
    snapshot_json ${jsonType} NOT NULL,
    before_json ${jsonType},
    report_json ${jsonType},
    created_at DATETIME(3) NOT NULL,
    FOREIGN KEY (env_id) REFERENCES environment(id) ON DELETE CASCADE
);
CREATE INDEX lab_catalog ON lab_sample(env_id,created_at);
CREATE TABLE lab_report (
    id ${identifierType} PRIMARY KEY,
    env_id ${identifierType} NOT NULL,
    sdk_version VARCHAR(128) NOT NULL,
    results_json ${jsonType} NOT NULL,
    created_at DATETIME(3) NOT NULL,
    FOREIGN KEY (env_id) REFERENCES environment(id) ON DELETE CASCADE
);
CREATE INDEX report_catalog ON lab_report(env_id,created_at);
