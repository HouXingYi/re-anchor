CREATE TABLE environment (
    id ${identifierType} PRIMARY KEY, name VARCHAR(160) NOT NULL,
    partition_key ${identifierType} NOT NULL UNIQUE, state VARCHAR(24) NOT NULL
);

CREATE TABLE task (
    id ${identifierType} PRIMARY KEY, env_id ${identifierType} NOT NULL, name VARCHAR(160) NOT NULL,
    active_rev INT NOT NULL DEFAULT 0, state VARCHAR(24) NOT NULL, updated_at DATETIME(3) NOT NULL,
    FOREIGN KEY (env_id) REFERENCES environment(id)
);

CREATE TABLE path_revision (
    id ${identifierType} PRIMARY KEY, env_id ${identifierType} NOT NULL,
    path_json ${jsonType} NOT NULL, digest BINARY(32) NOT NULL,
    UNIQUE (env_id,digest), FOREIGN KEY (env_id) REFERENCES environment(id)
);
CREATE TABLE draft (
    id ${identifierType} PRIMARY KEY, task_id ${identifierType} NOT NULL, base_revision INT NOT NULL,
    draft_revision INT NOT NULL, candidate_hash BINARY(32) NOT NULL, content_json ${jsonType} NOT NULL,
    status VARCHAR(24) NOT NULL, FOREIGN KEY (task_id) REFERENCES task(id)
);
CREATE TABLE evidence (
    id ${identifierType} PRIMARY KEY, draft_id ${identifierType} NOT NULL, draft_revision INT NOT NULL,
    candidate_hash BINARY(32) NOT NULL, proof_json ${jsonType} NOT NULL, created_at DATETIME(3) NOT NULL,
    FOREIGN KEY (draft_id) REFERENCES draft(id)
);
CREATE TABLE revision (
    task_id ${identifierType} NOT NULL, rev INT NOT NULL, parent_rev INT, path_id ${identifierType} NOT NULL,
    name VARCHAR(160) NOT NULL, bundle_json ${jsonType} NOT NULL, draft_id ${identifierType},
    evidence_id ${identifierType}, reason VARCHAR(32) NOT NULL, confirmed_at DATETIME(3) NOT NULL,
    PRIMARY KEY (task_id,rev), FOREIGN KEY (task_id) REFERENCES task(id),
    FOREIGN KEY (path_id) REFERENCES path_revision(id), FOREIGN KEY (draft_id) REFERENCES draft(id),
    FOREIGN KEY (evidence_id) REFERENCES evidence(id)
);
CREATE TABLE grant_record (
    id ${identifierType} PRIMARY KEY, task_id ${identifierType} NOT NULL, env_id ${identifierType} NOT NULL,
    path_digest BINARY(32) NOT NULL, mode VARCHAR(16) NOT NULL, state VARCHAR(16) NOT NULL,
    issued_at DATETIME(3) NOT NULL, revoked_at DATETIME(3), consumed_run ${identifierType},
    FOREIGN KEY (task_id) REFERENCES task(id), FOREIGN KEY (env_id) REFERENCES environment(id)
);
CREATE TABLE schedule (
    task_id ${identifierType} PRIMARY KEY, cadence VARCHAR(16) NOT NULL, zone VARCHAR(80) NOT NULL,
    anchor VARCHAR(48) NOT NULL, days INT NOT NULL, next_at DATETIME(3) NOT NULL, enabled BOOLEAN NOT NULL,
    FOREIGN KEY (task_id) REFERENCES task(id)
);
CREATE INDEX schedule_next ON schedule(enabled,next_at);
CREATE TABLE pending_run (
    task_id ${identifierType} PRIMARY KEY, first_due DATETIME(3) NOT NULL, last_due DATETIME(3) NOT NULL,
    blocked_reason VARCHAR(64), FOREIGN KEY (task_id) REFERENCES task(id)
);
CREATE TABLE browser_control (
    id INT PRIMARY KEY, client_instance_id ${identifierType}, workspace_epoch BIGINT,
    workspace VARCHAR(24), active_run ${identifierType}, last_heartbeat DATETIME(3)
);
INSERT INTO browser_control(id) VALUES (1);
CREATE TABLE replay_run (
    id ${identifierType} PRIMARY KEY, task_id ${identifierType} NOT NULL, env_id ${identifierType} NOT NULL,
    revision INT NOT NULL, grant_id ${identifierType} NOT NULL, repair_id ${identifierType},
    client_instance_id ${identifierType} NOT NULL, workspace_epoch BIGINT NOT NULL,
    run_trigger VARCHAR(16) NOT NULL, status VARCHAR(32) NOT NULL, reason_code VARCHAR(96),
    step_no INT, target_checked BOOLEAN NOT NULL, hit_count INT, started_at DATETIME(3) NOT NULL,
    ended_at DATETIME(3), snapshot_json ${jsonType} NOT NULL, result_json ${jsonType},
    FOREIGN KEY (task_id,revision) REFERENCES revision(task_id,rev),
    FOREIGN KEY (grant_id) REFERENCES grant_record(id)
);
CREATE INDEX run_history ON replay_run(task_id,started_at);
CREATE TABLE run_step (
    run_id ${identifierType} NOT NULL, step_no INT NOT NULL, status VARCHAR(32) NOT NULL,
    events_json ${jsonType} NOT NULL, updated_at DATETIME(3) NOT NULL,
    PRIMARY KEY (run_id,step_no), FOREIGN KEY (run_id) REFERENCES replay_run(id)
);
CREATE TABLE match_observation (
    run_id ${identifierType} NOT NULL, position_key ${identifierType} NOT NULL,
    attempt INT NOT NULL, baseline_rev INT NOT NULL, decision VARCHAR(64) NOT NULL,
    observation_json ${jsonType} NOT NULL, PRIMARY KEY(run_id,position_key,attempt),
    FOREIGN KEY (run_id) REFERENCES replay_run(id)
);
CREATE TABLE repair (
    id ${identifierType} PRIMARY KEY, task_id ${identifierType} NOT NULL, run_id ${identifierType} NOT NULL,
    base_revision INT NOT NULL, position_key ${identifierType} NOT NULL,
    incident_key BINARY(32) NOT NULL, candidate_hash BINARY(32) NOT NULL,
    fingerprint_json ${jsonType} NOT NULL, diff_json ${jsonType} NOT NULL, status VARCHAR(24) NOT NULL,
    proof_run_id ${identifierType}, published_rev INT, created_at DATETIME(3) NOT NULL,
    FOREIGN KEY (run_id) REFERENCES replay_run(id), FOREIGN KEY (task_id,base_revision) REFERENCES revision(task_id,rev)
);
CREATE INDEX repair_incident ON repair(incident_key,status);
CREATE TABLE snapshot_blob (
    digest BINARY(32) PRIMARY KEY, relative_path VARCHAR(100) NOT NULL, byte_size INT NOT NULL,
    format_version INT NOT NULL, state VARCHAR(24) NOT NULL
);
CREATE TABLE test_case (
    id ${identifierType} PRIMARY KEY, name VARCHAR(160) NOT NULL, source VARCHAR(16) NOT NULL,
    version INT NOT NULL, created_at DATETIME(3) NOT NULL
);
CREATE TABLE case_version (
    case_id ${identifierType} NOT NULL, version INT NOT NULL, content_json ${jsonType} NOT NULL,
    snapshot_digest BINARY(32), PRIMARY KEY(case_id,version),
    FOREIGN KEY (case_id) REFERENCES test_case(id), FOREIGN KEY (snapshot_digest) REFERENCES snapshot_blob(digest)
);
CREATE TABLE suite_run (
    id ${identifierType} PRIMARY KEY, status VARCHAR(24) NOT NULL, inputs_json ${jsonType} NOT NULL,
    started_at DATETIME(3) NOT NULL, ended_at DATETIME(3)
);
CREATE TABLE case_result (
    suite_id ${identifierType} NOT NULL, case_id ${identifierType} NOT NULL, version INT NOT NULL,
    result_json ${jsonType} NOT NULL, PRIMARY KEY (suite_id,case_id),
    FOREIGN KEY (suite_id) REFERENCES suite_run(id), FOREIGN KEY (case_id,version) REFERENCES case_version(case_id,version)
);
CREATE TABLE ai_job (
    id ${identifierType} PRIMARY KEY, operation VARCHAR(24) NOT NULL, status VARCHAR(24) NOT NULL, turn INT NOT NULL,
    draft_id ${identifierType}, draft_revision INT, run_id ${identifierType}, result_json ${jsonType},
    error_code VARCHAR(64), created_at DATETIME(3) NOT NULL, updated_at DATETIME(3) NOT NULL,
    FOREIGN KEY (draft_id) REFERENCES draft(id), FOREIGN KEY (run_id) REFERENCES replay_run(id)
);
CREATE TABLE ai_turn (
    job_id ${identifierType} NOT NULL, turn_no INT NOT NULL, input_hash BINARY(32) NOT NULL,
    status VARCHAR(24) NOT NULL, tool_call_id VARCHAR(96), audit_json ${jsonType},
    PRIMARY KEY(job_id,turn_no), FOREIGN KEY(job_id) REFERENCES ai_job(id)
);
CREATE TABLE command_receipt (
    operation VARCHAR(80) NOT NULL, idempotency_key VARBINARY(128) NOT NULL, request_hash BINARY(32) NOT NULL,
    response_json ${jsonType} NOT NULL, created_at DATETIME(3) NOT NULL, PRIMARY KEY(operation,idempotency_key)
);
