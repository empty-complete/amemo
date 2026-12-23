-- Versions of one record in several crystals (spec 2026-12-23-amemo-record-versions-design, plan
-- 2026-12-23-amemo-record-versions, decisions 1-6). Additive and instant: new nullable columns, indexes over ids that
-- are already unique, two new tables. No id, text or revision changes; nothing is backfilled.

-- 1. A row keeps the server's id when it is free here; otherwise it gets a local uuid7 and origin holds the server's
--    id. Wire id = coalesce(origin, id). Inside the program every id is local (amemo/sync_ids.py translates at the
--    edge of the exchange). Old rows have origin NULL: their wire id is their id.
ALTER TABLE atom ADD COLUMN origin uuid CHECK (origin <> id);
CREATE UNIQUE INDEX atom_crystal_origin ON atom (crystal, (coalesce(origin, id)));
CREATE INDEX atom_origin ON atom (origin) WHERE origin IS NOT NULL;

-- origin_hash: the server's content_hash when the body was translated (references rewritten to local ids); there
-- and back gives it again. parents: wire ids of the revisions this one was made from, without a foreign key (a
-- parent may live only on another computer). NULL means «the previous revision of the same row».
ALTER TABLE atom_revision
    ADD COLUMN origin uuid CHECK (origin <> id),
    ADD COLUMN origin_hash text CHECK (origin_hash ~ '^sha256-c[1-9][0-9]*:[0-9a-f]{64}$'),
    ADD COLUMN parents uuid[];
CREATE UNIQUE INDEX atom_revision_origin ON atom_revision (atom_id, origin) WHERE origin IS NOT NULL;
CREATE INDEX atom_revision_origin_any ON atom_revision (origin) WHERE origin IS NOT NULL;

ALTER TABLE link ADD COLUMN origin uuid CHECK (origin <> id);
CREATE INDEX link_origin ON link (origin) WHERE origin IS NOT NULL;

ALTER TABLE review_item ADD COLUMN origin uuid CHECK (origin <> id);
CREATE INDEX review_item_origin ON review_item (origin) WHERE origin IS NOT NULL;

-- 2. Objects of a copy: one object may belong to two servers (one file published to both), and a server object whose
--    id is a personal object here becomes a separate object with wire = the server's id.
ALTER TABLE sync_object ADD COLUMN wire uuid;
ALTER TABLE sync_object DROP CONSTRAINT sync_object_pkey;
ALTER TABLE sync_object ADD PRIMARY KEY (object_id, remote);
CREATE UNIQUE INDEX sync_object_wire ON sync_object (remote, (coalesce(wire, object_id)));

-- 3. Documents parked by an older version (a record whose id is taken here) apply after the upgrade by themselves:
--    the next exchange retries them once with an empty batch (sync.pull) and clears the flag.
ALTER TABLE remote ADD COLUMN retry boolean NOT NULL DEFAULT false;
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

-- 6. Answers about a pair, append-only. The newest row that is not undone is the base of the next comparison.
--    seen_key: version key of the cloud text that was shown; seen_revision: its wire revision id; seen_body: the text
--    itself when it is not one of the own revisions (so purge cannot take the base away). mine_before / mine_after:
--    own revisions around the answer (local ids). Only undone_at may be set, once.
CREATE TABLE version_answer (
    id            uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    pair          uuid NOT NULL REFERENCES version_pair (id) ON DELETE CASCADE,
    answer        text NOT NULL CHECK (answer IN ('keep', 'update', 'merge', 'own', 'send', 'same', 'different')),
    seen_key      text,
    seen_revision uuid,
    seen_body     jsonb CHECK (seen_body IS NULL OR jsonb_typeof(seen_body) = 'object'),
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
