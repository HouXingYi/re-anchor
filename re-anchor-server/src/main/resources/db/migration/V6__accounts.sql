-- V5 data stays with a known account. No login can claim unassigned records.
CREATE TABLE app_user (
    id ${identifierType} PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    name_key VARBINARY(384) NOT NULL UNIQUE
);
INSERT INTO app_user(id,name,name_key) VALUES ('local','本地用户','本地用户');

CREATE TABLE login_session (
    token_hash BINARY(32) PRIMARY KEY,
    owner_id ${identifierType} NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    FOREIGN KEY (owner_id) REFERENCES app_user(id) ON DELETE CASCADE
);
CREATE INDEX login_expiry ON login_session(expires_at);

ALTER TABLE environment ADD COLUMN owner_id ${identifierType} NOT NULL DEFAULT 'local';
ALTER TABLE environment ALTER COLUMN owner_id DROP DEFAULT;
ALTER TABLE environment ADD CONSTRAINT environment_owner FOREIGN KEY (owner_id) REFERENCES app_user(id);
CREATE INDEX owner_environments ON environment(owner_id, state, id);

ALTER TABLE command_receipt ADD COLUMN owner_id ${identifierType} NOT NULL DEFAULT 'local';
ALTER TABLE command_receipt ALTER COLUMN owner_id DROP DEFAULT;
ALTER TABLE command_receipt DROP PRIMARY KEY;
ALTER TABLE command_receipt ADD PRIMARY KEY (owner_id,operation,idempotency_key);
ALTER TABLE command_receipt ADD CONSTRAINT receipt_owner FOREIGN KEY (owner_id) REFERENCES app_user(id);
