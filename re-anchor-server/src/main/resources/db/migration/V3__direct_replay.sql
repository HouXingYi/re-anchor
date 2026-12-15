-- Keep the original foreign keys on historical runs. New runs do not create grants.
ALTER TABLE replay_run MODIFY COLUMN grant_id ${identifierType} NULL;

-- An enabled legacy schedule could be blocked by a revoked, missing or outdated grant.
-- Do not turn those blocked checks into automatic runs on upgrade.
UPDATE schedule SET enabled = FALSE
WHERE enabled = TRUE AND NOT EXISTS (
    SELECT 1 FROM task t
    JOIN revision r ON r.task_id = t.id AND r.rev = t.active_rev
    JOIN path_revision p ON p.id = r.path_id
    JOIN grant_record g ON g.task_id = t.id AND g.env_id = t.env_id AND g.path_digest = p.digest
    WHERE t.id = schedule.task_id AND g.mode = 'schedule' AND g.state = 'ACTIVE'
);

DELETE FROM pending_run WHERE NOT EXISTS (
    SELECT 1 FROM schedule s WHERE s.task_id = pending_run.task_id AND s.enabled = TRUE
);
