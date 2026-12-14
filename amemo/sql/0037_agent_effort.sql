-- Усилие выбранной модели и один провайдер OpenAI (spec: настройки Катализа после 0.1.0a18).
-- linker_effort / reviewer_effort — уровень, который владелец выбрал для модели слота (low, medium, high, …); NULL —
-- уровень клиента по умолчанию. Уровень не входит в профиль чата и в независимость проверки: это параметр хода той же
-- модели (amemo/maintenance/attest.py сравнивает модели).
ALTER TABLE maintenance_state
    ADD COLUMN linker_effort   text CHECK (linker_effort ~ '^[a-z]{2,16}$'),
    ADD COLUMN reviewer_effort text CHECK (reviewer_effort ~ '^[a-z]{2,16}$');

-- «ChatGPT / Codex» (вход Codex, клиент codex) и «OpenAI API» (ключ, клиент codex-api) стали одним провайдером OpenAI:
-- клиент следует активной учётной записи OpenAI (agents.accounts.openai_client). Ключи остаются в keeper_account как
-- были. Чтобы выбор не поменялся: если сохранённый выбор Катализа (первым — слот linker) — ChatGPT, ключи OpenAI
-- перестают быть активными и работает вход Codex; затем у сохранённых выборов OpenAI клиент приводится к активной
-- учётной записи.
UPDATE keeper_account SET active = false
 WHERE provider = 'openai' AND active
   AND (SELECT CASE WHEN linker ~ '^codex(-api)?:' THEN linker ELSE reviewer END
          FROM maintenance_state WHERE id = 1) LIKE 'codex:%';

UPDATE maintenance_state
   SET linker = CASE WHEN linker ~ '^codex(-api)?:' THEN regexp_replace(linker, '^codex(-api)?:',
                CASE WHEN EXISTS (SELECT 1 FROM keeper_account WHERE provider = 'openai' AND active)
                     THEN 'codex-api:' ELSE 'codex:' END) ELSE linker END,
       reviewer = CASE WHEN reviewer ~ '^codex(-api)?:' THEN regexp_replace(reviewer, '^codex(-api)?:',
                CASE WHEN EXISTS (SELECT 1 FROM keeper_account WHERE provider = 'openai' AND active)
                     THEN 'codex-api:' ELSE 'codex:' END) ELSE reviewer END
 WHERE id = 1;
