-- The page «Каталист» of a20 has no numbers of runs, of steps at once, of tokens and calls and no reserve for the talk:
-- 40 runs a day and 2 steps at once stay inside the program (amemo/catalyst/resources.py). A number chosen before
-- would hold him back with nothing on the screen to change it. The money limit stays as chosen.
UPDATE catalyst_settings
SET policy = policy - ARRAY['runs', 'parallel', 'tokens', 'calls', 'chat_reserve']
WHERE policy ?| ARRAY['runs', 'parallel', 'tokens', 'calls', 'chat_reserve'];

-- A model given before to Catalyst himself or to the three helpers of the background work has no place on the screen
-- either: he works by «Отвечает», «Модель» and «Аккаунт», they by his model. Left here it would go on choosing the
-- model of his jobs, a paid key without a question too. The models of the other helpers stand on their pages and stay.
UPDATE catalyst_settings
SET policy = jsonb_set(policy, '{roles}', (policy->'roles') - ARRAY['catalyst', 'linker', 'reviewer', 'verifier'])
WHERE (policy->'roles') ?| ARRAY['catalyst', 'linker', 'reviewer', 'verifier'];

-- «Рецензент» always works and «Проверяющий» follows «Сравнивать с документами»: neither has a switch of its own.
UPDATE catalyst_role_state SET archived = false WHERE role_id IN ('reviewer', 'verifier') AND archived;
