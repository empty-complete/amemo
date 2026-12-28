-- The page «Каталист» of a20 has no numbers of runs, of steps at once, of tokens and calls and no reserve for the talk:
-- 40 runs a day and 2 steps at once stay inside the program (amemo/catalyst/resources.py). A number chosen before
-- would hold him back with nothing on the screen to change it. The money limit stays as chosen.
UPDATE catalyst_settings
SET policy = policy - ARRAY['runs', 'parallel', 'tokens', 'calls', 'chat_reserve']
WHERE policy ?| ARRAY['runs', 'parallel', 'tokens', 'calls', 'chat_reserve'];

-- «Рецензент» always works and «Проверяющий» follows «Сравнивать с документами»: neither has a switch of its own.
UPDATE catalyst_role_state SET archived = false WHERE role_id IN ('reviewer', 'verifier') AND archived;
