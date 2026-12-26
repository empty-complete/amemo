-- 0061: ключи людей и компьютеров, подписи ревизий, прежние uid и тексты, ушедшие отсюда (net-5; спецификация
-- 2026-12-24-amemo-person-keys-design, раздел «Данные»). Файл целиком, с таблицами для net-6 и net-11; после слияния
-- не меняется. Секретов здесь нет: секрет человека — в <state>/keys/person.json, не в базе.

CREATE TABLE key_public (                       -- открытые ключи людей и компьютеров, один раз каждый
    id     text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
    set    text  NOT NULL CHECK (set ~ '^[a-z0-9-]{1,64}$'),
    public bytea NOT NULL CHECK (octet_length(public) <= 16384)
);
ALTER TABLE key_public ALTER COLUMN public SET STORAGE EXTERNAL;

CREATE TABLE person_key (                       -- «в этом кристалле у человека этот id»
    person      uuid NOT NULL,                  -- значением: identity.adopt сливает строки сам
    crystal     uuid,                           -- NULL — решено здесь: own, accepted, свой прежний
    id          text NOT NULL,
    state       text NOT NULL CHECK (state IN ('own', 'waiting', 'bound', 'accepted', 'replaced', 'barred')),
    by          text NOT NULL CHECK (by IN ('here', 'invite', 'author', 'device', 'put', 'admin', 'time', 'replace',
                                            'import', 'server')),
    stolen      boolean NOT NULL DEFAULT false, -- человек отметил «Прежний украден»
    seen        timestamptz NOT NULL DEFAULT now(),  -- id впервые предъявлен
    since       timestamptz NOT NULL DEFAULT now(),  -- нынешнее состояние с этого времени
    signed      text,                           -- утверждение person
    sig         bytea,
    former      jsonb NOT NULL DEFAULT '[]',    -- утверждения person о прежних uid: [{signed, sig}]
    next_id     text,                           -- чем заменён
    next_signed text,                           -- утверждение replace
    next_sig    bytea,
    next_sig_to bytea,
    UNIQUE NULLS NOT DISTINCT (person, crystal, id),
    CHECK (crystal IS NOT NULL OR state IN ('own', 'accepted', 'replaced')),
    CHECK (crystal IS NULL OR state NOT IN ('own', 'accepted')),
    CHECK ((signed IS NULL) = (sig IS NULL))
);
CREATE UNIQUE INDEX person_key_bound ON person_key (person, crystal) WHERE state = 'bound';
CREATE UNIQUE INDEX person_key_own ON person_key (state) WHERE state = 'own';
CREATE INDEX person_key_id ON person_key (id);
CREATE INDEX person_key_waiting ON person_key (seen) WHERE state = 'waiting';

CREATE TABLE computer_key (
    id            text NOT NULL,                -- чей
    key           text NOT NULL,
    person        uuid,                         -- чьим токеном предъявлен
    label         text CHECK (length(label) <= 200),  -- название устройства; участникам не уходит
    signed        text,                         -- утверждение computer; NULL — не заверен
    sig           bytea,
    join_signed   text,                         -- join с pair, пока не заверен
    join_sig      bytea,
    cancel_signed text,
    cancel_sig    bytea,
    cancelled     timestamptz,                  -- с этого времени подписи не считаются
    used          boolean NOT NULL DEFAULT false,  -- сервер: под текстом или сверкой кристалла есть его подпись
    closing       uuid[],                       -- свой компьютер: кристаллы, где доступ ещё не закрыт
    first_seen    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id, key),
    CHECK ((cancel_signed IS NULL) = (cancelled IS NULL))
);
CREATE INDEX computer_key_person ON computer_key (person);

CREATE TABLE revision_signature (
    revision   uuid NOT NULL REFERENCES atom_revision (id) ON DELETE CASCADE,
    person     uuid NOT NULL,
    role       text NOT NULL CHECK (role IN ('author', 'agent', 'together', 'sender', 'none')),
    id         text,
    key        text,
    signed     text CHECK (octet_length(signed) <= 4096),   -- NULL — «без подписи»
    sig        bytea CHECK (octet_length(sig) <= 16384),
    fits       boolean,                         -- NULL — не проверено
    why        text CHECK (length(why) <= 40),
    waiting    date,                            -- id ждёт взамен прежнего: слово сервера
    first_seen timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (revision, person, role),
    CHECK ((signed IS NULL) = (role = 'none'))
);
ALTER TABLE revision_signature ALTER COLUMN sig SET STORAGE EXTERNAL;
CREATE INDEX revision_signature_person ON revision_signature (person, first_seen DESC);
CREATE INDEX revision_signature_key ON revision_signature (id, key) WHERE signed IS NOT NULL;

CREATE TABLE person_was (                       -- мои другие uid
    uid     uuid NOT NULL,
    crystal uuid,                               -- NULL — прежний uid этой базы; иначе так меня знает этот кристалл
    since   timestamptz NOT NULL DEFAULT now(),
    UNIQUE NULLS NOT DISTINCT (uid, crystal)
);

CREATE TABLE written_here (
    changeset uuid PRIMARY KEY,                 -- author: местный пакет; sent: пакет сервера
    how       text NOT NULL CHECK (how IN ('author', 'sent'))  -- записал человек в редакторе; ушёл отсюда
);

CREATE FUNCTION amemo_key_note() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.person IS NULL OR NOT EXISTS (SELECT 1 FROM meta WHERE key = 'team') THEN
        RETURN NULL;
    END IF;
    PERFORM pg_advisory_xact_lock(7020378912966311943);    -- SYNC_LOCK, как amemo_sync_note
    INSERT INTO sync_log (seq, tx, mark, kind, ref)
    VALUES (nextval('sync_seq'), pg_current_xact_id(), gen_random_uuid(), 'person', NEW.person);
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER person_key_note AFTER INSERT OR UPDATE ON person_key DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (NEW.state IN ('bound', 'replaced', 'barred')) EXECUTE FUNCTION amemo_key_note();
CREATE CONSTRAINT TRIGGER computer_key_note AFTER INSERT OR UPDATE ON computer_key DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (NEW.used OR NEW.cancelled IS NOT NULL) EXECUTE FUNCTION amemo_key_note();
