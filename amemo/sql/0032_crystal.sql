-- Несколько локальных кристаллов (спецификация 2026-12-13-amemo-crystals-design, раздел «Данные»).
-- Кристалл — пометка записи, а не отдельная база: колонка atom.crystal. Основной кристалл — id = base_id из meta.
-- База, у которой base_id уже есть, получает основной кристалл здесь (имя — base_name, иначе «Основной»); новая
-- база — в db.prepare (amemo.crystals.ensure_main), в той же транзакции, где рождается её base_id: id выдаёт
-- только amemo/ids.py. Атом без указанного кристалла попадает в основной — значение по умолчанию.
CREATE TABLE crystal (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    name        text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 80),
    created_at  timestamptz NOT NULL DEFAULT now(),
    retired_at  timestamptz,
    merged_into uuid REFERENCES crystal (id),
    CHECK ((retired_at IS NULL) = (merged_into IS NULL)),
    CHECK (merged_into IS DISTINCT FROM id)
);
-- имя среди действующих не повторяется; без учёта регистра его сверяет amemo.crystals (lower() зависит от локали
-- кластера), индекс — страховка
CREATE UNIQUE INDEX crystal_name ON crystal (lower(name)) WHERE retired_at IS NULL;

CREATE FUNCTION amemo_main_crystal() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT (value #>> '{}')::uuid FROM meta WHERE key = 'base_id' $$;

INSERT INTO crystal (id, name)
SELECT (m.value #>> '{}')::uuid, coalesce(nullif(btrim(left(n.value #>> '{}', 80)), ''), 'Основной')
FROM meta m LEFT JOIN meta n ON n.key = 'base_name'
WHERE m.key = 'base_id';

ALTER TABLE atom ADD COLUMN crystal uuid NOT NULL DEFAULT amemo_main_crystal() REFERENCES crystal (id);
CREATE INDEX atom_crystal ON atom (crystal);

-- Журнал действий с кристаллами: только добавление, как folder_log. move — по строке на атом (source — откуда),
-- merge — одна строка (crystal — куда, source — влитый кристалл).
CREATE TABLE crystal_log (
    id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at       timestamptz NOT NULL DEFAULT now(),
    agent    text NOT NULL REFERENCES agent (id),
    person   uuid REFERENCES person (uid) ON UPDATE CASCADE,
    action   text NOT NULL CHECK (action IN ('create', 'rename', 'move', 'merge')),
    crystal  uuid NOT NULL REFERENCES crystal (id),
    source   uuid REFERENCES crystal (id),
    atom_id  uuid REFERENCES atom (id),
    detail   jsonb
);
CREATE INDEX crystal_log_crystal ON crystal_log (crystal, at);
CREATE INDEX crystal_log_atom ON crystal_log (atom_id) WHERE atom_id IS NOT NULL;

-- меняется только person (ON UPDATE CASCADE, когда amemo identity adopt меняет uid) — функция 0031
CREATE TRIGGER crystal_log_immutable BEFORE UPDATE OR DELETE ON crystal_log
    FOR EACH ROW EXECUTE FUNCTION amemo_changeset_person();
CREATE TRIGGER crystal_log_no_truncate BEFORE TRUNCATE ON crystal_log
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();
