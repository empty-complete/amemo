-- Работа команды (спецификация 2026-12-14-amemo-team-work-design, план того же дня). Номер 0037 занят веткой
-- feat/provider-models; миграции применяются по порядку имён, пропуск номера не мешает.

-- 1. Разрешённые и личные виды кристалла (amemo/team_kinds.py). Строки нет — умолчание: у кристалла сервера команды и
--    у подключённой копии — decision, deviation, question, note и личный вид person; у личного кристалла — без
--    ограничений. На сервере строку меняет администратор (PUT /crystals/{id}/kinds); в копию участника она приходит
--    полем kinds ответа GET /sync/state (amem.sync/1) и пишется только обменом. changed_by — агент на той базе, где
--    список задали (не синхронизируется).
CREATE TABLE crystal_kinds (
    crystal    uuid PRIMARY KEY REFERENCES crystal (id) ON DELETE CASCADE,
    allowed    text[] NOT NULL CHECK (cardinality(allowed) BETWEEN 1 AND 200),
    personal   text[] NOT NULL CHECK (cardinality(personal) <= 200),
    changed_at timestamptz NOT NULL DEFAULT now(),
    changed_by text,
    -- список выставлен при обновлении (или при amemo team init на базе с записями) — видно администратору
    upgraded_at timestamptz
);

-- Кристалл сервера команды, в котором до этой версии уже были записи, принимает умолчание и все виды, которые в нём
-- уже есть: обновление не сужает то, что команда писала. Зовут эта миграция и team.init (база с записями становится
-- сервером команды). Строку, которая уже есть, не трогает.
CREATE FUNCTION amemo_seed_crystal_kinds() RETURNS void LANGUAGE sql AS $$
    INSERT INTO crystal_kinds (crystal, allowed, personal, changed_at, changed_by, upgraded_at)
    SELECT c.id,
           ARRAY['decision', 'deviation', 'question', 'note']
           || coalesce((SELECT array_agg(k ORDER BY k) FROM (
                  SELECT DISTINCT a.kind AS k FROM atom a WHERE a.crystal = c.id AND a.kind IS NOT NULL
                  AND a.kind NOT IN ('decision', 'deviation', 'question', 'note') LIMIT 196) used), '{}'),
           ARRAY['person'], now(), 'amemo-upgrade', now()
    FROM crystal c
    WHERE EXISTS (SELECT 1 FROM meta WHERE key = 'team') AND EXISTS (SELECT 1 FROM atom a WHERE a.crystal = c.id)
    ON CONFLICT (crystal) DO NOTHING
$$;
SELECT amemo_seed_crystal_kinds();

-- 2. Отметка «прочитано до сих пор» (amemo/news.py), одна на (кристалл, человек). На сервере команды — у командного
--    кристалла, seq — номер sync_log: одна на все устройства участника. В своём amemo — у личных кристаллов, at —
--    время. Отметка только движется вперёд (news.read).
CREATE TABLE read_mark (
    crystal uuid NOT NULL REFERENCES crystal (id) ON DELETE CASCADE,
    person  uuid NOT NULL,
    seq     bigint NOT NULL DEFAULT 0 CHECK (seq >= 0),
    at      timestamptz,                                     -- NULL — ещё ничего не прочитано
    PRIMARY KEY (crystal, person)
);

-- 3. Свой amemo: последний ответ сервера «Новое» подключённого кристалла (до пяти событий и число непрочитанных) —
--    для сводки хука и счётчика GET /crystals без сети. Обновляется после обмена и после «прочитано».
ALTER TABLE remote ADD COLUMN news jsonb;

-- 4. Сервер команды: первая строка журнала записи, ревизии, связи или пункта («новое ли это после отметки»).
CREATE INDEX sync_log_ref ON sync_log (ref, seq);

-- 5. Своё устройство: привязка репозитория к кристаллу действует, только когда её подтвердил человек — в приложении
--    amemo, под своей сессией (cookie), а не из CLI: процесс с оболочкой не отличить от модели. Хук, встретив
--    неподтверждённую привязку, пишет запрос (pending); человек доверяет (trusted) или отклоняет (declined); отзыв
--    удаляет строку. root — корень git ровно в том виде, в каком его получил хук (путь, присланный клиентом и
--    переведённый hostpath): запрос и сверка — по одной форме, переименованная папка или ссылка доверия не наследуют.
CREATE TABLE project_trust (
    root         text NOT NULL CHECK (length(root) BETWEEN 1 AND 4096),
    crystal      uuid NOT NULL,
    crystal_name text CHECK (length(crystal_name) <= 200),
    state        text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'trusted', 'declined')),
    requested_at timestamptz NOT NULL DEFAULT now(),
    decided_at   timestamptz,
    decided_by   text CHECK (decided_by IS NULL OR decided_by LIKE 'person:%'),
    PRIMARY KEY (root, crystal)
);
