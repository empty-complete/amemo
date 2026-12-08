-- Объект — предустановленный вид атома (docs/superpowers/specs/2026-12-08-amemo-objects-as-atoms-design.md, разд. 3.1).
-- Сущности и их ревизии переходят в atom / atom_revision с теми же id, телами и content_hash; источники, связи,
-- пункты очереди, «о чём» и редакции перецепляются на атомы; журналы и производные таблицы перепомечаются 'atom';
-- таблицы сущностей удаляются. Ревизии не переписываются: тело старой ревизии объекта остаётся amem.entity/1,
-- текущую форму атома пишет amemo/legacy_entities.py после загрузки словаря (db.prepare).
-- Триггеры неизменяемости отключаются только на время UPDATE столбцов-указателей, в этой же транзакции.
-- Обратной миграции нет: откат — восстановление копии, снятой перед обновлением.

-- 1. Предпроверки: код класса не занят видом или живым псевдонимом вида, ключ объекта не занят атомом.
DO $$
DECLARE clash text;
BEGIN
    SELECT string_agg(e.code, ', ' ORDER BY e.code) INTO clash FROM concept e
    WHERE e.scheme = 'entity_class'
      AND (EXISTS (SELECT 1 FROM concept k WHERE k.scheme = 'kind' AND k.code = e.code)
           OR EXISTS (SELECT 1 FROM kind_alias a WHERE a.alias = e.code AND a.retired_at IS NULL));
    IF clash IS NOT NULL THEN
        RAISE EXCEPTION 'amemo 0029: % — both an atom kind and an entity class; rename one before upgrading', clash;
    END IF;
    SELECT string_agg(format('%s (atm:%s, ent:%s)', a.key, a.id, e.id), '; ' ORDER BY a.key) INTO clash
    FROM atom a JOIN entity e ON e.key = a.key;
    IF clash IS NOT NULL THEN
        RAISE EXCEPTION 'amemo 0029: keys taken by both an atom and an object: %; change one key before upgrading',
            clash;
    END IF;
END $$;

-- 2. Словарь: класс → вид семьи object; пары видов связей — только atom>atom.
INSERT INTO concept (scheme, code, data, origin, updated_at)
SELECT 'kind', code,
       jsonb_set(data, '{scheme}', '"kind"') || CASE WHEN data ? 'family' THEN '{}'::jsonb
                                                   ELSE '{"family": "object"}'::jsonb END,
       origin, now()
FROM concept WHERE scheme = 'entity_class';

UPDATE concept SET data = jsonb_set(data, '{pairs}', '["atom>atom"]'::jsonb)
WHERE scheme = 'rel' AND data ? 'pairs';

-- 3. Записи и ревизии — с теми же id.
INSERT INTO atom (id, key, kind, status, created_at, status_changed_at, folder)
SELECT id, key, entity_class, status, created_at, status_changed_at, folder FROM entity;

INSERT INTO atom_revision (id, atom_id, n, schema_version, payload, content_hash, changeset_id, valid_from, valid_to,
                           recorded_at, review_state, reviewed_by, reviewed_at)
SELECT id, entity_id, n, schema_version, payload, content_hash, changeset_id, valid_from, valid_to,
       recorded_at, review_state, reviewed_by, reviewed_at
FROM entity_revision;

-- 4. Проекции «о чём» и редакций: внешние ключи ведут на atom.
ALTER TABLE atom_about DROP CONSTRAINT atom_about_entity_id_fkey;
ALTER TABLE atom_about RENAME COLUMN entity_id TO about_id;
ALTER TABLE atom_about ADD CONSTRAINT atom_about_about_id_fkey FOREIGN KEY (about_id) REFERENCES atom (id);
ALTER INDEX atom_about_entity RENAME TO atom_about_target;

ALTER TABLE edition DROP CONSTRAINT edition_entity_id_fkey, DROP CONSTRAINT edition_edition_of_fkey;
ALTER TABLE edition RENAME COLUMN entity_id TO atom_id;
ALTER TABLE edition ADD CONSTRAINT edition_atom_id_fkey FOREIGN KEY (atom_id) REFERENCES atom (id),
    ADD CONSTRAINT edition_edition_of_fkey FOREIGN KEY (edition_of) REFERENCES atom (id);

-- 5. Источники.
ALTER TABLE source DISABLE TRIGGER source_immutable;
UPDATE source SET atom_revision_id = entity_revision_id, entity_revision_id = NULL
WHERE entity_revision_id IS NOT NULL;
ALTER TABLE source ENABLE TRIGGER source_immutable;
ALTER TABLE source DROP COLUMN entity_revision_id;                  -- уходят source_entity_position и CHECK пары
ALTER TABLE source ALTER COLUMN atom_revision_id SET NOT NULL;
ALTER TABLE source DROP CONSTRAINT source_edition_id_fkey,
    ADD CONSTRAINT source_edition_id_fkey FOREIGN KEY (edition_id) REFERENCES atom (id);

-- 6. Связи: концы — только атомы; индексы строятся заново по одному столбцу.
ALTER TABLE link DISABLE TRIGGER link_immutable;
UPDATE link SET src_atom = coalesce(src_atom, src_entity), src_entity = NULL,
                dst_atom = coalesce(dst_atom, dst_entity), dst_entity = NULL
WHERE src_entity IS NOT NULL OR dst_entity IS NOT NULL;
ALTER TABLE link ENABLE TRIGGER link_immutable;
ALTER TABLE link DROP COLUMN src_entity, DROP COLUMN dst_entity;    -- уходят link_src, link_dst, link_active и CHECK
ALTER TABLE link ALTER COLUMN src_atom SET NOT NULL, ALTER COLUMN dst_atom SET NOT NULL,
    ADD CONSTRAINT link_not_loop CHECK (src_atom <> dst_atom);
CREATE INDEX link_src ON link (src_atom);
CREATE INDEX link_dst ON link (dst_atom);
-- одна действующая связь одного вида между двумя записями; у симметричных A→B и B→A — одна (как в 0001)
CREATE UNIQUE INDEX link_active ON link (
    rel,
    (CASE WHEN rel IN ('contradicts', 'same_as', 'see_also') THEN least(src_atom, dst_atom) ELSE src_atom END),
    (CASE WHEN rel IN ('contradicts', 'same_as', 'see_also') THEN greatest(src_atom, dst_atom) ELSE dst_atom END))
    WHERE retired_at IS NULL;

-- 7. Очередь проверки.
ALTER TABLE review_item DISABLE TRIGGER review_item_check;
UPDATE review_item SET atom_revision_id = entity_revision_id, entity_revision_id = NULL, target = 'atom'
WHERE entity_revision_id IS NOT NULL;
ALTER TABLE review_item ENABLE TRIGGER review_item_check;
ALTER TABLE review_item DROP COLUMN entity_revision_id;              -- уходят review_item_open и CHECK пары
ALTER TABLE review_item ALTER COLUMN atom_revision_id SET NOT NULL;
CREATE UNIQUE INDEX review_item_open ON review_item (atom_revision_id, reason) WHERE state IN ('queued', 'claimed');

CREATE OR REPLACE FUNCTION amemo_review_item_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    owner uuid;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amemo: пункт очереди нельзя удалить';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.state <> 'queued' THEN
            RAISE EXCEPTION 'amemo: пункт очереди создаётся в состоянии queued, а не %', NEW.state;
        END IF;
        SELECT atom_id INTO owner FROM atom_revision WHERE id = NEW.atom_revision_id;
        IF owner IS DISTINCT FROM NEW.record_id THEN
            RAISE EXCEPTION 'amemo: ревизия пункта очереди принадлежит другой записи';
        END IF;
        RETURN NEW;
    END IF;
    -- меняется только ход работы над пунктом: кто взял, до когда, когда закрыт
    IF (to_jsonb(NEW) - 'state' - 'claimed_by' - 'claimed_until' - 'closed_at')
       IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'claimed_by' - 'claimed_until' - 'closed_at') THEN
        RAISE EXCEPTION 'amemo: пункт очереди нельзя изменить — только ход работы (состояние, кто взял, срок)';
    END IF;
    IF OLD.state IN ('done', 'obsolete') THEN
        RAISE EXCEPTION 'amemo: закрытый пункт очереди (%) не открывается снова', OLD.state;
    END IF;
    IF NOT ((OLD.state = 'queued' AND NEW.state = 'claimed')
            OR (OLD.state = 'claimed' AND NEW.state IN ('claimed', 'queued'))
            OR (OLD.state IN ('queued', 'claimed') AND NEW.state IN ('done', 'obsolete'))) THEN
        RAISE EXCEPTION 'amemo: переход пункта очереди % → % не разрешён', OLD.state, NEW.state;
    END IF;
    RETURN NEW;
END
$$;

-- 8. Журналы и производные: меняется только метка вида записи. CHECK пока допускают старое значение;
-- столбцы target убираются отдельной чисткой после 0.3.0.
ALTER TABLE status_log DISABLE TRIGGER status_log_immutable;
UPDATE status_log SET target = 'atom' WHERE target = 'entity';
ALTER TABLE status_log ENABLE TRIGGER status_log_immutable;
ALTER TABLE folder_log DISABLE TRIGGER folder_log_immutable;
UPDATE folder_log SET target = 'atom' WHERE target = 'entity';
ALTER TABLE folder_log ENABLE TRIGGER folder_log_immutable;
ALTER TABLE import_history DISABLE TRIGGER import_history_immutable;
UPDATE import_history SET target = 'atom' WHERE target = 'entity';
ALTER TABLE import_history ENABLE TRIGGER import_history_immutable;
ALTER TABLE revision_verbatim DISABLE TRIGGER revision_verbatim_immutable;
UPDATE revision_verbatim SET target = 'atom' WHERE target = 'entity';
ALTER TABLE revision_verbatim ENABLE TRIGGER revision_verbatim_immutable;
UPDATE search_document SET target = 'atom' WHERE target = 'entity';
UPDATE search_code SET target = 'atom' WHERE target = 'entity';
UPDATE embedding SET target = 'atom' WHERE target = 'entity';

CREATE OR REPLACE FUNCTION amemo_verbatim_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM atom_revision WHERE id = NEW.revision_id) THEN
        RAISE EXCEPTION 'revision_verbatim: no revision %', NEW.revision_id;
    END IF;
    RETURN NEW;
END $$;

-- 9. Таблицы сущностей и схема словаря entity_class. Без CASCADE: забытая зависимость — ошибка миграции.
DROP VIEW entity_current;
DROP TABLE entity_revision;
DROP TABLE entity;
DELETE FROM concept WHERE scheme = 'entity_class';
