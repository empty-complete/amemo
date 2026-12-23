-- Versions of one record in several crystals (spec 2026-12-23-amemo-record-versions-design, plan
-- 2026-12-23-amemo-record-versions, decisions 1-6). Additive: new nullable columns, indexes over ids (one pass over
-- atom_revision, link and review_item to build the wire-id indexes), new local tables. No id, text or revision
-- changes; nothing is backfilled.

-- 1. A row keeps the server's id when it is free here; otherwise it gets a local uuid7 and origin holds the server's
--    id. Wire id = coalesce(origin, id). Inside the program every id is local (amemo/sync_ids.py translates at the
--    edge of the exchange). Old rows have origin NULL: their wire id is their id.
ALTER TABLE atom ADD COLUMN origin uuid CHECK (origin <> id);
CREATE UNIQUE INDEX atom_crystal_origin ON atom (crystal, (coalesce(origin, id)));
CREATE INDEX atom_origin ON atom (origin) WHERE origin IS NOT NULL;

-- origin_hash: the server's content_hash when the body was translated (references rewritten to local ids); there
-- and back gives it again. parents: wire ids of the revisions this one was made from, without a foreign key (a
-- parent may live only on another computer). NULL means «the previous revision of the same row». origin_n: the
-- server's number of a revision that got the next free local number because the copy already used the server's one
-- (a server restored from an older backup numbers new revisions again); the exchange speaks the server's number.
ALTER TABLE atom_revision
    ADD COLUMN origin uuid CHECK (origin <> id),
    ADD COLUMN origin_hash text CHECK (origin_hash ~ '^sha256-c[1-9][0-9]*:[0-9a-f]{64}$'),
    ADD COLUMN parents uuid[],
    ADD COLUMN origin_n integer CHECK (origin_n >= 1 AND origin_n <> n);
CREATE UNIQUE INDEX atom_revision_origin ON atom_revision (atom_id, origin) WHERE origin IS NOT NULL;
CREATE INDEX atom_revision_origin_any ON atom_revision (origin) WHERE origin IS NOT NULL;
-- the exchange finds a revision, link or review item by its wire id (sync.py, sync_ids.py): one index lookup per
-- document instead of a scan of the table (review exchange-5)
CREATE INDEX atom_revision_wire ON atom_revision ((coalesce(origin, id)));
-- versions of one record find one note imported at home and on a server by its import hash (amemo.versions.store
-- discover): only revisions that carry one are read, not the text of every record (review actions-11)
CREATE INDEX atom_revision_import_hash ON atom_revision ((payload->'provenance'->>'import_hash'))
    WHERE payload->'provenance' ? 'import_hash';

ALTER TABLE link ADD COLUMN origin uuid CHECK (origin <> id);
CREATE INDEX link_origin ON link (origin) WHERE origin IS NOT NULL;
CREATE INDEX link_wire ON link ((coalesce(origin, id)));

ALTER TABLE review_item ADD COLUMN origin uuid CHECK (origin <> id);
CREATE INDEX review_item_origin ON review_item (origin) WHERE origin IS NOT NULL;
CREATE INDEX review_item_wire ON review_item ((coalesce(origin, id)));

-- 2. Objects of a copy: one object may belong to two servers (one file published to both), and a server object whose
--    id is a personal object here becomes a separate object with wire = the server's id.
ALTER TABLE sync_object ADD COLUMN wire uuid;
ALTER TABLE sync_object DROP CONSTRAINT sync_object_pkey;
ALTER TABLE sync_object ADD PRIMARY KEY (object_id, remote);
CREATE UNIQUE INDEX sync_object_wire ON sync_object (remote, (coalesce(wire, object_id)));

-- 3. Documents parked by an older version (a record whose id is taken here) apply after the upgrade by themselves:
--    the next exchange retries them once with an empty batch (sync.pull) and clears the flag.
ALTER TABLE remote ADD COLUMN retry boolean NOT NULL DEFAULT false;
-- false from a restart of reading (reconnect, restored server, restore, purge) until a page with more = false is
-- applied: before that, what is unconfirmed is not «lost» yet (review privacy-8)
ALTER TABLE remote ADD COLUMN complete boolean NOT NULL DEFAULT true;
-- the end of the server's journal named by the last page read (its optional field last): with cursor it says how far
-- an unfinished read is; NULL — the server does not send it
ALTER TABLE remote ADD COLUMN journal_end bigint;
UPDATE remote SET retry = true WHERE EXISTS (SELECT 1 FROM sync_parked p WHERE p.remote = remote.id);

-- 4. The crystal row itself says which cloud crystal it copies: address, base and name. It travels in a backup (the
--    remote row with its token does not), so after a restore the copy is still guarded and can be connected again.
ALTER TABLE crystal ADD COLUMN mirror jsonb CHECK (mirror IS NULL OR jsonb_typeof(mirror) = 'object');
UPDATE crystal c SET mirror = jsonb_build_object('url', r.url, 'base', r.base, 'name', r.crystal_name)
FROM remote r WHERE r.crystal = c.id;

-- 5. An own record and its version in a cloud crystal (filled by amemo/versions/store.py, part 3). One pair per own
--    record and cloud crystal. crystal has no foreign key and cloud is set to NULL when the copy is removed: the
--    pair, its base texts and the answers outlive disconnecting and purge. found: how the pair was found.
--    different: when the person said «these are different records» (state 0), NULL otherwise.
CREATE TABLE version_pair (
    id         uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    mine       uuid NOT NULL REFERENCES atom (id) ON DELETE CASCADE,
    crystal    uuid NOT NULL,
    wire       uuid NOT NULL,
    cloud      uuid REFERENCES atom (id) ON DELETE SET NULL,
    found      text NOT NULL CHECK (found IN ('id', 'publish', 'own', 'copy', 'import', 'equal', 'person')),
    different  timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (mine, crystal),
    CHECK (cloud IS DISTINCT FROM mine)
);
CREATE INDEX version_pair_cloud ON version_pair (cloud) WHERE cloud IS NOT NULL;
CREATE INDEX version_pair_wire ON version_pair (crystal, wire);

-- 6. Answers about a pair, append-only. Two things are kept apart (decision 1 of the fix round 3):
--    seen — the main cloud text my version was last compared with: seen_key, its version key; seen_revision, its
--    wire revision id; seen_body, the text itself (references by wire id) when it is not one of the own revisions,
--    so purge cannot take the base away. The newest seen is the base of the state and of a merge with the main head.
--    taken — the newest cloud revision whose content really is in my text (update, merge, own, same, base; NULL for
--    keep, send and different, which take nothing): taken_revision, its wire id; taken_body, its text by wire id
--    when no own revision has it. A sent version names it as its parent. proposal — send: the wire id of the
--    proposed revision. mine_before / mine_after: own revisions around the answer (local ids). base: no person
--    answered; the common text proven with the cloud row of a copy this cloud crystal replaced (a server made again
--    from a bundle, amemo.remote.rebuild). Only undone_at may be set, once.
CREATE TABLE version_answer (
    id            uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    pair          uuid NOT NULL REFERENCES version_pair (id) ON DELETE CASCADE,
    answer        text NOT NULL CHECK (answer IN ('keep', 'update', 'merge', 'own', 'send', 'same', 'different',
                                                    'base')),
    seen_key      text,
    seen_revision uuid,
    seen_body     jsonb CHECK (seen_body IS NULL OR jsonb_typeof(seen_body) = 'object'),
    taken_revision uuid,
    taken_body    jsonb CHECK (taken_body IS NULL OR jsonb_typeof(taken_body) = 'object'),
    proposal      uuid,
    mine_before   uuid,
    mine_after    uuid,
    agent         text NOT NULL REFERENCES agent (id),
    at            timestamptz NOT NULL DEFAULT clock_timestamp(),
    undone_at     timestamptz
);
CREATE INDEX version_answer_pair ON version_answer (pair, at DESC);

CREATE FUNCTION amemo_version_answer_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.undone_at IS NULL AND NEW.undone_at IS NOT NULL
       AND (to_jsonb(NEW) - 'undone_at') = (to_jsonb(OLD) - 'undone_at') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0001',
        MESSAGE = 'amemo: an answer about versions is not changed; undo it (undone_at) and answer again';
END $$;
CREATE TRIGGER version_answer_append_only BEFORE UPDATE ON version_answer
    FOR EACH ROW EXECUTE FUNCTION amemo_version_answer_append_only();

-- 7. The guard of a copy (0036) is stricter in apply mode: before, a batch passed everything and only the Python
--    checks of sync._Apply kept personal rows safe. Now the database itself refuses, also in apply mode, every write
--    to a row outside the crystal being exchanged (plan decision 3). Purge does not use apply mode.
CREATE OR REPLACE FUNCTION amemo_sync_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    mode text := coalesce(current_setting('amemo.sync', true), '');
    rid uuid;
    home uuid;
    old_home uuid;
    r record;
    dst_home uuid;
    target uuid;
    retiring boolean := false;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM remote WHERE crystal IS NOT NULL) THEN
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
        -- OLD and NEW of link only here: other tables have no retired_at
        IF TG_OP = 'UPDATE' THEN
            retiring := OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL;
        END IF;
    END IF;
    -- a batch of the server writes only rows of the connected crystal it belongs to (amemo.sync_crystal, set by
    -- sync.applying): never a personal row, never a row of another copy, never a link that leaves the crystal
    IF mode = 'apply' THEN
        target := nullif(current_setting('amemo.sync_crystal', true), '')::uuid;
        IF target IS NULL OR NOT EXISTS (SELECT 1 FROM remote WHERE crystal = target)
           OR home IS DISTINCT FROM target OR (old_home IS NOT NULL AND old_home IS DISTINCT FROM target)
           OR (TG_TABLE_NAME = 'link' AND dst_home IS DISTINCT FROM target
               -- retiring a link of this crystal that ends on a personal row (published before its target went
               -- home, or to a record with a version here) is allowed: it only ends the link (exchange-6)
               AND NOT retiring) THEN
            RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'amemo_sync: the exchange of a connected crystal '
                'writes only rows of that crystal; this row belongs to another crystal';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_TABLE_NAME = 'link' THEN
        -- retiring such a link only ends it: the checks below still refuse it when the server knows it
        IF EXISTS (SELECT 1 FROM remote WHERE crystal = home) AND dst_home IS DISTINCT FROM home AND NOT retiring THEN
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

-- 8. Which objects belong to the copy of a crystal, with the server's id: sync_object goes with remote and is not in a
--    backup, this table is (it holds no token). remote.adopt rebuilds sync_object from it after a restore, so the
--    files of the copy keep their ids (review exchange-8, life-10, privacy-6). A trigger keeps it in step.
CREATE TABLE mirror_object (
    crystal   uuid NOT NULL REFERENCES crystal (id) ON DELETE CASCADE,
    object_id uuid NOT NULL REFERENCES object (id) ON DELETE CASCADE,
    wire      uuid,
    origin    text NOT NULL CHECK (origin IN ('pulled', 'local')),
    PRIMARY KEY (crystal, object_id)
);

CREATE FUNCTION amemo_mirror_object() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- only an object leaving a living connection (purge); a connection removed whole keeps its mapping
        DELETE FROM mirror_object m USING remote r
        WHERE r.id = OLD.remote AND m.crystal = r.crystal AND m.object_id = OLD.object_id;
        RETURN OLD;
    END IF;
    INSERT INTO mirror_object (crystal, object_id, wire, origin)
    SELECT c.id, NEW.object_id, NEW.wire, NEW.origin FROM remote r JOIN crystal c ON c.id = r.crystal
    WHERE r.id = NEW.remote
    ON CONFLICT (crystal, object_id) DO UPDATE SET wire = EXCLUDED.wire, origin = EXCLUDED.origin;
    RETURN NEW;
END $$;

CREATE TRIGGER sync_object_mirror AFTER INSERT OR UPDATE OR DELETE ON sync_object
    FOR EACH ROW EXECUTE FUNCTION amemo_mirror_object();

INSERT INTO mirror_object (crystal, object_id, wire, origin)
SELECT c.id, so.object_id, so.wire, so.origin FROM sync_object so JOIN remote r ON r.id = so.remote
JOIN crystal c ON c.id = r.crystal
ON CONFLICT (crystal, object_id) DO NOTHING;

-- 9. A server names only the people it introduced here (review privacy-9): named_by is the crystal whose exchange
--    gave the name (no foreign key: it survives a restore, where connections are made again). A name from the own
--    base or from another server stays as it is.
ALTER TABLE person ADD COLUMN named_by uuid;
