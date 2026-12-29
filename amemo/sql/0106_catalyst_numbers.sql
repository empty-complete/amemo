-- The page «Каталист» of a20 has no numbers of runs, of steps at once, of tokens and calls and no reserve for the talk:
-- 40 runs a day and 2 steps at once stay inside the program (amemo/catalyst/resources.py). A number chosen before
-- would hold him back with nothing on the screen to change it. The money limit stays as chosen.
UPDATE catalyst_settings
SET policy = policy - ARRAY['runs', 'parallel', 'tokens', 'calls', 'chat_reserve']
WHERE policy ?| ARRAY['runs', 'parallel', 'tokens', 'calls', 'chat_reserve'];

-- Jobs still honour an earlier assignment. Drop only obsolete keys and choices that repeat the default.
-- Within each client use the order of tariffs.candidates at this update; the reviewer reads it from the end, so that
-- the second look is of another model (orchestrator.definition).
WITH models(provider, client, model, effort, pos) AS (
    VALUES ('claude', 'claude-api', 'claude-sonnet-5-5', 'low', 1),
           ('claude', 'claude-api', 'claude-opus-5-5', 'low', 2),
           ('openai', 'codex-api', 'gpt-5.4-mini-2026-03-17', NULL, 1),
           ('openai', 'codex-api', 'gpt-5.4-2026-03-05', NULL, 2)
), paid AS (
    SELECT a.active, m.client, m.pos,
           jsonb_build_object('id', a.id, 'client', m.client, 'model', m.model, 'effort', m.effort) AS choice
    FROM models m JOIN keeper_account a USING (provider)
), profiles(profile, effort, pos) AS (
    SELECT coalesce(linker, CASE WHEN NOT explicit_agents THEN 'claude-code:claude-opus-5-5' END),
           linker_effort, 1
    FROM maintenance_state
    UNION ALL
    SELECT coalesce(reviewer, CASE WHEN NOT explicit_agents THEN 'codex:gpt-5.5-codex' END),
           reviewer_effort, 2
    FROM maintenance_state WHERE independent_review
), choices(client, pos, choice) AS (
    SELECT client, pos, choice FROM paid WHERE active
    UNION ALL
    SELECT p.client, p.pos,
           jsonb_build_object('id', 'signin', 'client', p.client, 'model', p.model, 'effort', p.effort)
    FROM (
        SELECT CASE split_part(profile, ':', 1)
                   WHEN 'claude-code' THEN 'claude-code'
                   WHEN 'codex' THEN 'codex'
                   WHEN 'codex-api' THEN 'codex'
               END AS client, split_part(profile, ':', 2) AS model, effort, pos
        FROM profiles
    ) p
    WHERE p.client IS NOT NULL AND NOT EXISTS (
        SELECT FROM keeper_account
        WHERE active AND provider = CASE p.client WHEN 'codex' THEN 'openai' ELSE 'claude' END
    )
), owners AS (
    SELECT owner, policy->'roles' AS roles, ARRAY(SELECT jsonb_array_elements_text(coalesce(
        policy->'order', '["claude-code","codex","opencode","claude-api","codex-api"]'::jsonb))) AS priority
    FROM catalyst_settings
    WHERE (policy->'roles') ?| ARRAY['catalyst', 'linker', 'reviewer', 'verifier']
), obsolete AS (
    SELECT owner, array_agg(role) AS names
    FROM owners CROSS JOIN LATERAL jsonb_each(roles) AS r(role, pin)
    WHERE role IN ('catalyst', 'linker', 'reviewer', 'verifier') AND (
        -- A sign-in follows its client across model changes. The environment can choose it too.
        (pin->>'client' NOT IN ('claude-code', 'codex') AND NOT EXISTS (SELECT FROM paid WHERE choice = pin))
        OR (pin = (SELECT choice FROM choices
                   ORDER BY array_position(priority, client), CASE role WHEN 'reviewer' THEN -pos ELSE pos END LIMIT 1)
            -- With an independent check even his default can be ruled out by the preceding step.
            AND NOT (role = 'reviewer' AND (SELECT independent_review FROM maintenance_state))
            -- Even an inactive key can come back before this sign-in in the owner's order.
            AND NOT (pin->>'client' IN ('claude-code', 'codex') AND
                     least(array_position(priority, 'claude-api'), array_position(priority, 'codex-api'))
                     < array_position(priority, pin->>'client')))
    )
    GROUP BY owner
)
UPDATE catalyst_settings s SET policy = jsonb_set(s.policy, '{roles}', (s.policy->'roles') - obsolete.names)
FROM obsolete WHERE s.owner = obsolete.owner;

-- «Рецензент» always works and «Проверяющий» follows «Сравнивать с документами»: neither has a switch of its own.
UPDATE catalyst_role_state SET archived = false WHERE role_id IN ('reviewer', 'verifier') AND archived;
