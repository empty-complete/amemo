-- Дубликаты записей (спецификация 2026-12-15-amemo-duplicates-design, план 2026-12-15-amemo-duplicates).

-- 1. Причина очереди «дубликат»: две записи одного вида, похоже, об одной вещи.
ALTER TABLE review_item DROP CONSTRAINT review_item_reason_check;
ALTER TABLE review_item ADD CONSTRAINT review_item_reason_check CHECK (reason IN ('semantic', 'warning', 'high_risk',
    'semantic_doubt', 'edit', 'source_changed', 'audit', 'calibration', 'imported', 'divergence', 'duplicate'));

-- 2. Названия текущих ревизий для поиска кандидатов (amemo/names.py: keys) — производная, как search_code: строит
--    search.refresh_record, перестраивает rebuild_search (db.prepare после смены search.PROJECTION).
CREATE TABLE record_name (
    record_id  uuid NOT NULL REFERENCES atom (id),
    key        text NOT NULL CHECK (key ~ '^[nw]:'),
    PRIMARY KEY (record_id, key)
);
CREATE INDEX record_name_key ON record_name (key);

-- 3. «Это другая вещь»: объявление модели при создании записи (distinct_from) — её утверждение, и решение человека.
--    Пара упорядочена (a < b). Действующая отметка одна на пару; человек может её снять (withdrawn_*), строка остаётся.
--    Утверждение модели не даёт отклонять запись, но человеку пара предлагается один раз; решение человека — окончательно,
--    пока он сам его не снимет.
CREATE TABLE distinct_pair (
    id            uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    a             uuid NOT NULL REFERENCES atom (id),
    b             uuid NOT NULL REFERENCES atom (id),
    reason        text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
    agent         text NOT NULL REFERENCES agent (id),
    changeset_id  uuid REFERENCES changeset (id),
    created_at    timestamptz NOT NULL,
    withdrawn_at  timestamptz,
    withdrawn_by  text REFERENCES agent (id),
    CHECK (a < b),
    CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL))
);
CREATE UNIQUE INDEX distinct_pair_live ON distinct_pair (a, b) WHERE withdrawn_at IS NULL;

CREATE FUNCTION amemo_distinct_pair_withdraw() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amemo: отметку «это разные» нельзя удалить — только снять';
    END IF;
    IF (to_jsonb(NEW) - 'withdrawn_at' - 'withdrawn_by') IS DISTINCT FROM (to_jsonb(OLD) - 'withdrawn_at' - 'withdrawn_by')
       OR OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL THEN
        RAISE EXCEPTION 'amemo: у отметки «это разные» меняется только отметка снятия, один раз';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER distinct_pair_immutable BEFORE UPDATE OR DELETE ON distinct_pair
    FOR EACH ROW EXECUTE FUNCTION amemo_distinct_pair_withdraw();
CREATE TRIGGER distinct_pair_no_truncate BEFORE TRUNCATE ON distinct_pair
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();

-- 4. Объединение двух записей (amemo/merges.py): всё, что нужно для отмены. Сами изменения — ревизия остающейся,
--    статус второй, связи — в обычных таблицах под пакетом changeset_id. Меняется только отметка отмены, один раз.
CREATE TABLE record_merge (
    id               uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    crystal          uuid NOT NULL REFERENCES crystal (id),
    kind             text NOT NULL,
    survivor         uuid NOT NULL REFERENCES atom (id),
    retired          uuid NOT NULL REFERENCES atom (id),
    changeset_id     uuid NOT NULL REFERENCES changeset (id),
    survivor_before  integer NOT NULL,
    survivor_after   integer NOT NULL,
    retired_status   text NOT NULL,
    survivor_status  text NOT NULL,           -- статус остающейся до объединения: отмена его возвращает
    moved            jsonb NOT NULL CHECK (jsonb_typeof(moved) = 'array'),
    closed_items     jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(closed_items) = 'array'),  -- отмена их вернёт
    auto             boolean NOT NULL,
    rule             text NOT NULL CHECK (rule IN ('same_name', 'other_name', 'initials', 'meaning', 'chosen')),
    agent            text NOT NULL REFERENCES agent (id),
    created_at       timestamptz NOT NULL,
    undone_at        timestamptz,
    undone_by        uuid REFERENCES changeset (id),
    CHECK (survivor <> retired),
    CHECK ((undone_at IS NULL) = (undone_by IS NULL))
);
CREATE UNIQUE INDEX record_merge_live ON record_merge (retired) WHERE undone_at IS NULL;
CREATE INDEX record_merge_survivor ON record_merge (survivor);

CREATE FUNCTION amemo_record_merge_undo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amemo: объединение нельзя удалить — только отменить';
    END IF;
    IF (to_jsonb(NEW) - 'undone_at' - 'undone_by') IS DISTINCT FROM (to_jsonb(OLD) - 'undone_at' - 'undone_by')
       OR OLD.undone_at IS NOT NULL OR NEW.undone_at IS NULL THEN
        RAISE EXCEPTION 'amemo: у объединения меняется только отметка отмены, один раз';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER record_merge_immutable BEFORE UPDATE OR DELETE ON record_merge
    FOR EACH ROW EXECUTE FUNCTION amemo_record_merge_undo();
CREATE TRIGGER record_merge_no_truncate BEFORE TRUNCATE ON record_merge
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();

-- 5. Настройка «Каталист объединяет явные дубликаты» — выключена: обход только предлагает, явные пары человек
--    объединяет одним действием в очереди; Каталист сам — только когда человек включит (на сервере команды не читается).
ALTER TABLE maintenance_state ADD COLUMN auto_merge boolean NOT NULL DEFAULT false;

-- 6. Поиск, построенный до record_name (версия проекции 4 и выше без таблицы), строится заново: так названия появятся.
UPDATE meta SET value = '3'::jsonb WHERE key = 'search_projection' AND jsonb_typeof(value) = 'number'
    AND (value #>> '{}')::int >= 4;
