-- Only free a slot owned by an obsolete, terminal run. Other owners keep their lease.
UPDATE browser_control SET active_run = NULL
WHERE active_run IN (SELECT id FROM replay_run WHERE status IN ('OUTCOME_UNKNOWN', 'REVIEWED'));

-- Preserve existing failure details and the original step journal for history.
UPDATE replay_run
SET status = 'FAILED',
    reason_code = COALESCE(reason_code, 'UNVERIFIED_ACTION'),
    ended_at = COALESCE(ended_at, CURRENT_TIMESTAMP),
    step_no = COALESCE(step_no, (SELECT MAX(s.step_no) FROM run_step s WHERE s.run_id = replay_run.id), 0)
WHERE status IN ('OUTCOME_UNKNOWN', 'REVIEWED');
