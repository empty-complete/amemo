-- Catalyst compares the records of programs with their documents by himself (a20).

-- A portion of his pass is a group decision of its own: from it «Вернуть» knows the statuses before it.
ALTER TABLE review_batch ADD COLUMN run_id uuid;
CREATE INDEX review_batch_run ON review_batch (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX review_batch_item_verification ON review_batch_item (verification_id);

-- From now on he compares and merges clear repeats without being asked, 200 records a pass instead of 100. A
-- number the person chose stays, and so does the background work itself (enabled). What changed in this base
-- is told once, after the first pass and only to one who has an agent; together with the message of 0092
-- while that one is open: one message with one «Вернуть» (amemo/catalyst/notices.py). uuidv7: see 0092.
WITH changed AS (
    SELECT jsonb_object_agg(v.name, v.was) AS was, jsonb_object_agg(v.name, v.becomes) AS becomes
    FROM maintenance_state m, LATERAL (VALUES
        ('catalyst_verifies', to_jsonb(m.catalyst_verifies), 'true'::jsonb),
        ('auto_merge', to_jsonb(m.auto_merge), 'true'::jsonb),
        ('verify_budget', to_jsonb(m.verify_budget),
            to_jsonb(CASE m.verify_budget WHEN 100 THEN 200 ELSE m.verify_budget END))) v (name, was, becomes)
    WHERE v.was <> v.becomes
), told AS (
    UPDATE catalyst_notice n SET old_value = n.old_value || c.was, new_value = n.new_value || c.becomes,
        created_at = now(), seen_at = NULL
    FROM changed c WHERE n.key = 'defaults' AND n.answered_at IS NULL AND c.was IS NOT NULL
    RETURNING n.id
)
INSERT INTO catalyst_notice (id, kind, key, setting, old_value, new_value)
    SELECT uuidv7(), 'defaults', 'defaults', 'maintenance', c.was, c.becomes
    FROM maintenance_state m, changed c
    WHERE c.was IS NOT NULL AND NOT EXISTS (SELECT 1 FROM told)
        AND (m.enabled OR m.explicit_agents OR m.linker IS NOT NULL OR m.last_run_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'team');

ALTER TABLE maintenance_state
    ALTER COLUMN catalyst_verifies SET DEFAULT true,
    ALTER COLUMN auto_merge SET DEFAULT true,
    ALTER COLUMN verify_budget SET DEFAULT 200;
UPDATE maintenance_state SET catalyst_verifies = true, auto_merge = true,
    verify_budget = CASE verify_budget WHEN 100 THEN 200 ELSE verify_budget END;
