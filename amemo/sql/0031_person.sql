-- Человек и авторство каждой ревизии (спецификация 2026-12-13-amemo-person-identity-design).
-- person.uid — постоянный идентификатор человека (UUIDv7 из amemo/ids.py), один во всех кристаллах; name — имя для
-- показа; agent — как человек называется в этом кристалле (person:anna), NULL — известен только по перенесённым
-- записям. agent.id и всё, что на него ссылается, не меняется: это локальное имя, а не идентификатор.
-- Строки людей, которые уже писали, и changeset.person их пакетов заполняет amemo.identity.upgrade (db.prepare):
-- uid выдаёт только amemo/ids.py.
CREATE TABLE person (
    uid   uuid PRIMARY KEY,
    name  text,
    agent text UNIQUE REFERENCES agent (id) CHECK (agent LIKE 'person:%')
);

-- человек пакета: кто сделал изменение или для кого его сделала модель (amemo.identity.for_changeset)
ALTER TABLE changeset ADD COLUMN person uuid REFERENCES person (uid) ON UPDATE CASCADE;
CREATE INDEX changeset_person ON changeset (person);
-- человек исходной ревизии подборки (uid из подборки; строки person у него может не быть)
ALTER TABLE import_history ADD COLUMN person uuid;

-- Пакет по-прежнему не меняется и не удаляется — кроме колонки person: её заполняет upgrade и обновляет
-- ON UPDATE CASCADE, когда amemo identity adopt меняет uid владельца.
CREATE FUNCTION amemo_changeset_person() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'person') = (to_jsonb(OLD) - 'person') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'amemo: % в таблице % запрещено — записи не меняются и не удаляются', TG_OP, TG_TABLE_NAME;
END
$$;

DROP TRIGGER changeset_immutable ON changeset;
CREATE TRIGGER changeset_immutable BEFORE UPDATE OR DELETE ON changeset
    FOR EACH ROW EXECUTE FUNCTION amemo_changeset_person();
