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
    changed_by text
);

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
