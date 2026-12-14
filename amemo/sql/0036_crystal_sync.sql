-- Синхронизация командного кристалла (спецификация 2026-12-14-amemo-crystal-sync-design, план
-- 2026-12-14-amemo-crystal-sync). id выдаёт только amemo/ids.py; mark журнала — отпечаток строки, а не id.

-- 1. Ключ записи уникален внутри кристалла (спорное решение 2): у командной и личной записи может быть один ключ.
--    Поиск по ключу предпочитает кристалл ссылающейся записи, затем основной (records.resolve).
ALTER TABLE atom DROP CONSTRAINT atom_key_key;
CREATE UNIQUE INDEX atom_crystal_key ON atom (crystal, key) WHERE key IS NOT NULL;

-- 2. Одно содержимое файла может принадлежать двум объектам: личному и объекту сервера команды (id сервера).
--    Свои загрузки по-прежнему находят существующий объект по digest под OBJECTS_LOCK (amemo/objects.py); второй
--    объект с тем же digest создают только применение порции и push на сервере. Текст файла (object_text) хранится
--    по содержимому и общий для всех объектов с этим digest: внешнего ключа нет, строки удаляет только
--    objects.text (перечитывание) и sync.purge (digest, которого не осталось ни у одной версии).
ALTER TABLE object_text DROP CONSTRAINT object_text_digest_fkey;
ALTER TABLE object_version DROP CONSTRAINT object_version_digest_key;
CREATE INDEX object_version_digest ON object_version (digest) WHERE digest IS NOT NULL;
-- То же для страницы сайта (адрес) и переписки (название): объект сервера с тем же адресом — другой объект копии.
-- Свои записи по-прежнему находят существующий объект явным поиском под OBJECTS_LOCK (objects._without_file).
DROP INDEX object_web_url;
DROP INDEX object_message_name;
CREATE INDEX object_web_url ON object (url) WHERE kind = 'web';
CREATE INDEX object_message_name ON object (original_name) WHERE kind = 'message';

-- 3. Пункт очереди «расхождение»: правка сделана от ревизии, которая на сервере команды уже не текущая.
ALTER TABLE review_item DROP CONSTRAINT review_item_reason_check;
ALTER TABLE review_item ADD CONSTRAINT review_item_reason_check CHECK (reason IN ('semantic', 'warning', 'high_risk',
    'semantic_doubt', 'edit', 'source_changed', 'audit', 'calibration', 'imported', 'divergence'));

-- 4. Журнал изменений сервера команды (план, раздел (b)). Строка — «изменилось это»: документ строит
--    amemo/sync_docs.py из текущего состояния при чтении. Номер выдаётся при фиксации: отложенные триггеры
--    срабатывают на COMMIT, берут рекомендательную блокировку SYNC_LOCK (держится до конца транзакции и снимается
--    после того, как фиксация стала видимой) и только тогда берут nextval. Поэтому номер меньше уже видимого
--    принадлежит транзакции, которая к этому моменту зафиксирована и видна или откачена: чтение «после N» одним
--    снимком ничего не пропускает. CACHE 1 обязателен: кэш последовательности раздал бы номера не по порядку.
--    Вне режима команды (нет meta.team) строк нет. mark — случайный отпечаток строки, а не id: по нему клиент
--    узнаёт, что журнал не тот (сервер восстановлен из копии), даже если номера совпали.
CREATE SEQUENCE sync_seq CACHE 1;
CREATE TABLE sync_log (
    seq  bigint PRIMARY KEY,
    tx   xid8 NOT NULL,
    mark uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('atom', 'revision', 'link', 'review', 'person', 'object')),
    ref  uuid NOT NULL,
    at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sync_log_tx ON sync_log (tx);
CREATE TRIGGER sync_log_immutable BEFORE UPDATE OR DELETE ON sync_log
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER sync_log_no_truncate BEFORE TRUNCATE ON sync_log
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();

CREATE FUNCTION amemo_sync_note() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    ref uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM meta WHERE key = 'team') THEN
        RETURN NULL;
    END IF;
    -- ветки IF, а не одно выражение CASE: поле NEW другой таблицы в невыполненной ветке не разбирается
    IF TG_TABLE_NAME IN ('status_log', 'folder_log') THEN
        ref := NEW.record_id;
    ELSIF TG_TABLE_NAME = 'source' THEN
        ref := NEW.atom_revision_id;
    ELSIF TG_TABLE_NAME = 'person' THEN
        ref := NEW.uid;
    ELSIF TG_TABLE_NAME = 'object_version' THEN
        ref := NEW.object_id;
    ELSE
        ref := NEW.id;
    END IF;
    PERFORM pg_advisory_xact_lock(7020378912966311943);           -- SYNC_LOCK: «amemo» + 7
    INSERT INTO sync_log (seq, tx, mark, kind, ref)
    VALUES (nextval('sync_seq'), pg_current_xact_id(), gen_random_uuid(), TG_ARGV[0], ref);
    -- запись перенесли в другой кристалл (crystals.move/merge): её история раньше не отдавалась участникам, если
    -- кристалл был не командный, — журнал получает строки всех её ревизий, связей и пунктов очереди
    -- вложенные IF: поле OLD.crystal есть только у atom, а одно выражение plpgsql разбирает целиком
    IF TG_TABLE_NAME = 'atom' AND TG_OP = 'UPDATE' THEN
        IF OLD.crystal IS DISTINCT FROM NEW.crystal THEN
            PERFORM amemo_sync_history(ARRAY[NEW.id]);
        END IF;
    END IF;
    RETURN NULL;
END $$;

-- Строки журнала всей истории записей atoms (ревизии, связи из них и в них, пункты очереди, объекты источников).
-- Вызывается под SYNC_LOCK — из amemo_sync_note и amemo_sync_backfill.
CREATE FUNCTION amemo_sync_history(atoms uuid[]) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(7020378912966311943);
    INSERT INTO sync_log (seq, tx, mark, kind, ref)
    SELECT nextval('sync_seq'), pg_current_xact_id(), gen_random_uuid(), kind, ref FROM (
        SELECT 1 AS k, 'atom' AS kind, a.id AS ref, a.id AS o FROM atom a WHERE a.id = ANY(atoms)
        UNION ALL SELECT 2, 'object', s.object_id, s.object_id FROM source s JOIN atom_revision r
            ON r.id = s.atom_revision_id WHERE r.atom_id = ANY(atoms)
        UNION ALL SELECT 3, 'revision', r.id, r.id FROM atom_revision r WHERE r.atom_id = ANY(atoms)
        UNION ALL SELECT 4, 'link', l.id, l.id FROM link l WHERE l.src_atom = ANY(atoms) OR l.dst_atom = ANY(atoms)
        UNION ALL SELECT 5, 'review', i.id, i.id FROM review_item i WHERE i.record_id = ANY(atoms)
    ) rows ORDER BY k, o;
END $$;

-- База, которая стала сервером команды с записями (amemo team init на непустой базе, 0036 на работающем сервере):
-- журнал получает строки всех записей командного кристалла и людей, иначе участник, читающий с начала, их не увидел
-- бы. Вызывают team.init и конец этой миграции.
CREATE FUNCTION amemo_sync_backfill() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(7020378912966311943);
    INSERT INTO sync_log (seq, tx, mark, kind, ref)
    SELECT nextval('sync_seq'), pg_current_xact_id(), gen_random_uuid(), 'person', uid FROM person ORDER BY uid;
    PERFORM amemo_sync_history(coalesce((SELECT array_agg(id ORDER BY id) FROM atom
                                         WHERE crystal = amemo_main_crystal()), '{}'));
END $$;

CREATE CONSTRAINT TRIGGER atom_sync AFTER INSERT OR UPDATE ON atom
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('atom');
CREATE CONSTRAINT TRIGGER status_log_sync AFTER INSERT ON status_log
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('atom');
CREATE CONSTRAINT TRIGGER folder_log_sync AFTER INSERT ON folder_log
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('atom');
CREATE CONSTRAINT TRIGGER atom_revision_sync AFTER INSERT OR UPDATE ON atom_revision
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('revision');
CREATE CONSTRAINT TRIGGER source_sync AFTER UPDATE ON source
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('revision');
CREATE CONSTRAINT TRIGGER link_sync AFTER INSERT OR UPDATE ON link
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('link');
CREATE CONSTRAINT TRIGGER review_item_sync AFTER INSERT OR UPDATE ON review_item
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('review');
CREATE CONSTRAINT TRIGGER person_sync AFTER INSERT OR UPDATE ON person
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('person');
CREATE CONSTRAINT TRIGGER object_version_sync AFTER INSERT ON object_version
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('object');

-- 5. Свой amemo: подключённый кристалл (remote, 0033) получает синхронизацию. crystal — id кристалла сервера; в
--    своей базе это строка crystal с тем же id, записи копии — atom.crystal = он. base — id базы сервера (другой —
--    обмен остановлен). cursor/cursor_mark — отметка «получено до» (номер и отпечаток строки журнала сервера).
ALTER TABLE remote
    ADD COLUMN base uuid,
    ADD COLUMN sync boolean NOT NULL DEFAULT false,
    ADD COLUMN cursor bigint NOT NULL DEFAULT 0 CHECK (cursor >= 0),
    ADD COLUMN cursor_mark uuid,
    ADD COLUMN sync_state text CHECK (sync_state IN ('in_sync', 'partial', 'offline', 'revoked', 'other_server', 'detached',
                                                     'history_changed', 'format_newer', 'conflict')),
    ADD COLUMN sync_error text,
    ADD COLUMN synced_at timestamptz;
CREATE UNIQUE INDEX remote_crystal ON remote (crystal) WHERE crystal IS NOT NULL;

-- Что сервер знает: записи и связи, которые принесла порция или сервер принял от этого устройства. Командная запись
-- не отсюда — «не отправлено»; известную серверу запись меняет только применение порции (сторож ниже).
CREATE TABLE sync_known (
    ref       uuid PRIMARY KEY,
    remote    uuid NOT NULL REFERENCES remote (id) ON DELETE CASCADE,
    kind      text NOT NULL CHECK (kind IN ('atom', 'link', 'revision')),
    -- false — известно было до переподключения (amemo remote add после remove): сервер мог потерять это при
    -- восстановлении; следующая порция с этим документом снова ставит true. Удаление копии не трогает того, что
    -- сервер не подтвердил
    confirmed boolean NOT NULL DEFAULT true,
    -- отметка журнала сервера, с которой пришёл последний применённый документ записи: документ с отметкой меньше
    -- (отложенный и применённый позже) не возвращает её прежние статус и папку. Порядок — по журналу сервера, а не
    -- по часам: часы устройства и сервера не сравниваются
    seq       bigint
);
CREATE INDEX sync_known_remote ON sync_known (remote);

-- Очередь отправки: единица — новые записи (их текущая ревизия) и связи одного локального пакета. id единицы — id
-- пакета на сервере; повтор после обрыва — тот же id (сервер ответит прежним ответом). sent — ушла, ответа нет.
CREATE TABLE sync_outbox (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    remote      uuid NOT NULL REFERENCES remote (id) ON DELETE CASCADE,
    changeset   uuid NOT NULL,
    agent       text NOT NULL,
    records     uuid[] NOT NULL,
    revisions   uuid[] NOT NULL,
    links       uuid[] NOT NULL,
    state       text NOT NULL CHECK (state IN ('unsent', 'sent', 'accepted', 'rejected')),
    reason      jsonb,
    created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
    sent_at     timestamptz,
    answered_at timestamptz
);
CREATE INDEX sync_outbox_open ON sync_outbox (remote, created_at) WHERE state IN ('unsent', 'sent');

-- Объекты (файлы, страницы, переписка) копии командного кристалла: пришедшие с сервера и заведённые для командных
-- записей этого устройства. Командная запись ссылается только на них; push отправляет только их — личный объект с
-- тем же содержимым (его имя, версии, черновики) не уходит никогда.
CREATE TABLE sync_object (
    object_id uuid PRIMARY KEY REFERENCES object (id),
    remote    uuid NOT NULL REFERENCES remote (id) ON DELETE CASCADE,
    origin    text NOT NULL CHECK (origin IN ('pulled', 'local'))
);

-- Документ порции, который нельзя применить (ссылка вне кристалла, нарушение ограничений): откладывается здесь
-- целиком, обмен идёт дальше; при каждом следующем обмене отложенные пробуются снова. Число — в GET /crystals.
-- Один документ — одна строка (вид и id документа); новее пришедший того же документа заменяет прежний (seq — отметка
-- порции, с которой он пришёл). Строк не больше sync.PARKED_MAX на подключение: сверх — порция не применяется, связь
-- в conflict (видимая остановка, документы не отбрасываются молча).
CREATE TABLE sync_parked (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    remote    uuid NOT NULL REFERENCES remote (id) ON DELETE CASCADE,
    kind      text NOT NULL,
    ref       text NOT NULL,
    seq       bigint NOT NULL,
    doc       jsonb NOT NULL,
    reason    text NOT NULL,
    parked_at timestamptz NOT NULL DEFAULT now(),
    attempts  integer NOT NULL DEFAULT 1,
    UNIQUE (remote, kind, ref)
);
CREATE INDEX sync_parked_remote ON sync_parked (remote, seq, id);

-- Файлы копии, которые не скачались: следующая попытка — не раньше next_at (пауза растёт), остальные качаются.
CREATE TABLE sync_fetch (
    remote   uuid NOT NULL REFERENCES remote (id) ON DELETE CASCADE,
    digest   text NOT NULL CHECK (digest ~ '^sha256:[0-9a-f]{64}$'),
    attempts integer NOT NULL,
    next_at  timestamptz NOT NULL,
    error    text,
    PRIMARY KEY (remote, digest)
);

-- Сторож копии: запись подключённого кристалла (и её ревизии, связи из неё, пункты очереди, журналы статуса и папок,
-- источники) меняется только при amemo.sync = 'apply' (применение порции) или 'local' (своя запись, которой
-- сервер ещё не знает: новая без сети, исправление отклонённой, публикация, перенос неотправленной в личный кристалл).
-- Связь из командной записи на запись другого кристалла запрещена всегда. В состоянии revoked новые записи
-- запрещены. Удаление копии (sync.purge) выключает триггеры пользователя на время своей транзакции.
CREATE FUNCTION amemo_sync_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    mode text := coalesce(current_setting('amemo.sync', true), '');
    rid uuid;
    home uuid;
    old_home uuid;
    r record;
    dst_home uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM remote WHERE crystal IS NOT NULL) OR mode = 'apply' THEN
        RETURN NEW;
    END IF;
    IF TG_TABLE_NAME = 'atom' THEN
        rid := NEW.id;
        home := NEW.crystal;
        IF TG_OP = 'UPDATE' THEN
            old_home := OLD.crystal;
        END IF;
    ELSIF TG_TABLE_NAME = 'atom_revision' THEN
        rid := NEW.atom_id;
    ELSIF TG_TABLE_NAME = 'link' THEN
        rid := NEW.src_atom;
    ELSIF TG_TABLE_NAME = 'source' THEN
        SELECT atom_id INTO rid FROM atom_revision WHERE id = NEW.atom_revision_id;
    ELSE
        rid := NEW.record_id;
    END IF;
    IF home IS NULL THEN
        SELECT crystal INTO home FROM atom WHERE id = rid;
    END IF;
    IF TG_TABLE_NAME = 'link' THEN
        SELECT crystal INTO dst_home FROM atom WHERE id = NEW.dst_atom;
        IF EXISTS (SELECT 1 FROM remote WHERE crystal = home) AND dst_home IS DISTINCT FROM home THEN
            RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'amemo_sync: a team record cannot link to a record '
                'of another crystal: publish that record into the team crystal first';
        END IF;
    END IF;
    FOR r IN SELECT * FROM remote WHERE crystal IN (home, old_home) LOOP
        IF mode <> 'local' THEN
            RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'amemo_sync: the crystal ' || r.name
                || ' is synchronised with a team server: change its records through the server';
        END IF;
        -- запрет новых записей читателю и отозванному — только на запись в командный кристалл; вынести свою
        -- неотправленную запись в личный кристалл можно всегда: ни одно состояние не запирает свой текст
        IF r.role = 'reader' AND home = r.crystal AND (TG_OP = 'INSERT' OR old_home IS DISTINCT FROM home) THEN
            RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'amemo_sync: the role in the crystal ' || r.name
                || ' is reader: a reader does not write into the team crystal';
        END IF;
        -- запись в единице, ушедшей без ответа: сервер, может быть, уже принял её — правка ждёт ответа. Если обмен
        -- остановлен (отзыв, другой сервер, отключено…), ответа не будет: тогда запись можно только вынести в личный
        -- кристалл (и править там), но не править на месте — правка на месте не ушла бы на сервер никогда
        IF EXISTS (SELECT 1 FROM sync_outbox o WHERE o.remote = r.id AND o.state = 'sent'
                   AND (rid = ANY(o.records) OR (TG_TABLE_NAME = 'link' AND NEW.id = ANY(o.links)))) THEN
            IF coalesce(r.sync_state, '') NOT IN ('revoked', 'other_server', 'history_changed', 'format_newer',
                                                  'detached') THEN
                RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'amemo_sync: the record ' || rid
                    || ' was sent and the server has not answered yet: exchange first';
            ELSIF NOT (TG_TABLE_NAME = 'atom' AND TG_OP = 'UPDATE' AND old_home = r.crystal
                       AND home IS DISTINCT FROM r.crystal) THEN
                RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'amemo_sync: the exchange of ' || r.name
                    || ' is stopped and the record ' || rid || ' was sent without an answer: move it to a personal '
                    || 'crystal to edit it';
            END IF;
        END IF;
        IF r.sync_state = 'revoked' AND home = r.crystal AND (TG_OP = 'INSERT' OR old_home IS DISTINCT FROM home) THEN
            RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'amemo_sync: access to the crystal ' || r.name
                || ' was revoked: new records are not accepted';
        END IF;
        IF EXISTS (SELECT 1 FROM sync_known WHERE ref = rid)
           AND NOT (TG_TABLE_NAME = 'link' AND TG_OP = 'INSERT') THEN
            RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'amemo_sync: the record ' || rid
                || ' is already on the team server: change it through the server (a connection is needed)';
        END IF;
        IF TG_TABLE_NAME = 'link' AND TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM sync_known WHERE ref = NEW.id) THEN
            RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'amemo_sync: the link ' || NEW.id
                || ' is already on the team server: change it through the server';
        END IF;
    END LOOP;
    RETURN NEW;
END $$;

CREATE TRIGGER atom_sync_guard BEFORE INSERT OR UPDATE ON atom
    FOR EACH ROW EXECUTE FUNCTION amemo_sync_guard();
CREATE TRIGGER atom_revision_sync_guard BEFORE INSERT OR UPDATE ON atom_revision
    FOR EACH ROW EXECUTE FUNCTION amemo_sync_guard();
CREATE TRIGGER link_sync_guard BEFORE INSERT OR UPDATE ON link
    FOR EACH ROW EXECUTE FUNCTION amemo_sync_guard();
CREATE TRIGGER source_sync_guard BEFORE INSERT OR UPDATE ON source
    FOR EACH ROW EXECUTE FUNCTION amemo_sync_guard();
CREATE TRIGGER review_item_sync_guard BEFORE INSERT OR UPDATE ON review_item
    FOR EACH ROW EXECUTE FUNCTION amemo_sync_guard();
CREATE TRIGGER status_log_sync_guard BEFORE INSERT ON status_log
    FOR EACH ROW EXECUTE FUNCTION amemo_sync_guard();
CREATE TRIGGER folder_log_sync_guard BEFORE INSERT ON folder_log
    FOR EACH ROW EXECUTE FUNCTION amemo_sync_guard();

-- Сервер команды, который уже работал до этой миграции: журнал начинается со всей истории командного кристалла.
SELECT amemo_sync_backfill() WHERE EXISTS (SELECT 1 FROM meta WHERE key = 'team');

-- Последний номер ревизии записи (amemo/numbering.py, N_MAX — тот же предел, тест сверяет): ни один путь записи не
-- создаст ревизию, которую участник командного кристалла не примет.
ALTER TABLE atom_revision ADD CONSTRAINT atom_revision_n_max CHECK (n <= 100000);
