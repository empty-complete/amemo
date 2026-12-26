-- Files in cloud crystals (literature design, section 4.4; plan parts lit-29, lit-30a, lit-31). A record goes to a
-- cloud crystal with or without the bytes of its file; a signed «I checked this quote» travels with it. The file is
-- written whole now: a correction takes a number 0076-0079. Additive only: no existing row changes, one new column.

-- a witness of a check: «this person checked the quote at this place of this revision against this file». The key is
-- the shared id of the revision (coalesce(origin, id)), the place of the source in its sources (from zero) and the
-- uid of the person, never a local id. signed is the statement as it came (RFC 8785, text, not jsonb); fits is what
-- keys.check answered here (bad is never kept); fits and received_at stay on this computer (amemo/sync_schema.py)
CREATE TABLE source_witness (
    revision_wire  uuid NOT NULL,
    position       integer NOT NULL CHECK (position >= 0),
    person         uuid NOT NULL,
    verdict        text NOT NULL,
    page           integer,
    digest         text,
    quote_hash     text,
    checked_at     timestamptz NOT NULL,
    signed         text CHECK (octet_length(signed) <= 4096),
    sig            bytea CHECK (octet_length(sig) <= 16384),
    fits           text NOT NULL CHECK (fits IN ('fits', 'unchecked', 'unsigned')),
    first_seen     timestamptz NOT NULL DEFAULT now(),
    received_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (revision_wire, position, person),
    CHECK ((signed IS NULL) = (sig IS NULL)),
    CHECK ((fits = 'unsigned') = (signed IS NULL))
);
ALTER TABLE source_witness ALTER COLUMN signed SET STORAGE EXTERNAL;
ALTER TABLE source_witness ALTER COLUMN sig SET STORAGE EXTERNAL;

-- on a server: who sent the bytes of a file to a crystal, and who took them back («Забрать файл»). uid by value, no
-- foreign key on person_key (design, section 4)
CREATE TABLE sync_file (
    crystal     uuid NOT NULL,
    digest      text NOT NULL CHECK (digest <> ''),
    sent_by     uuid,
    sent_at     timestamptz NOT NULL DEFAULT now(),
    removed_by  uuid,
    removed_at  timestamptz,
    PRIMARY KEY (crystal, digest)
);

-- on a computer: what it knows about the files of a connected crystal. pages and stored as the server named them
-- beside the file version; taken_at — when the server said the file was taken back; send — what the person chose in
-- the preview of a publication, written in the transaction of the publication so a restart before sending keeps it
CREATE TABLE cloud_file (
    remote    uuid NOT NULL REFERENCES remote (id) ON DELETE CASCADE,
    digest    text NOT NULL CHECK (digest <> ''),
    pages     integer CHECK (pages >= 0),
    stored    boolean,
    taken_at  timestamptz,
    send      boolean,
    PRIMARY KEY (remote, digest)
);

-- bytes fetched by «Открыть» from a cloud crystal: a cache of at most 1 GB, not a copy
CREATE TABLE view_cache (
    digest      text PRIMARY KEY CHECK (digest <> ''),
    size        bigint NOT NULL CHECK (size >= 0),
    fetched_at  timestamptz NOT NULL DEFAULT now(),
    used_at     timestamptz NOT NULL DEFAULT now()
);

-- revisions whose witnesses wait to be sent without the revision itself (design 10.6)
ALTER TABLE sync_outbox ADD COLUMN witnesses uuid[] NOT NULL DEFAULT '{}';

-- the journal of the exchange: a new witness and a taken file change what the server already gave, and a member who
-- exchanged earlier would not see them without a row in sync_log. Same condition and lock as amemo_sync_note
-- (0036_crystal_sync.sql); no new kinds of rows: a revision and an object
CREATE FUNCTION amemo_sync_note_files() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM meta WHERE key = 'team') THEN
        RETURN NULL;
    END IF;
    PERFORM pg_advisory_xact_lock(7020378912966311943);           -- SYNC_LOCK: «amemo» + 7
    IF TG_TABLE_NAME = 'source_witness' THEN
        INSERT INTO sync_log (seq, tx, mark, kind, ref)
        SELECT nextval('sync_seq'), pg_current_xact_id(), gen_random_uuid(), 'revision', r.id
        FROM atom_revision r WHERE coalesce(r.origin, r.id) = NEW.revision_wire;
    ELSE
        INSERT INTO sync_log (seq, tx, mark, kind, ref)
        SELECT nextval('sync_seq'), pg_current_xact_id(), gen_random_uuid(), 'object', o.object_id
        FROM (SELECT DISTINCT v.object_id FROM object_version v WHERE v.digest = NEW.digest ORDER BY 1) o;
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER source_witness_sync_note AFTER INSERT ON source_witness
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note_files();
CREATE CONSTRAINT TRIGGER sync_file_sync_note AFTER INSERT OR UPDATE ON sync_file
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note_files();
