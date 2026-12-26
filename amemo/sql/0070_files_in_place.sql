-- Files in place (literature, spec 2026-12-24-amemo-literature-design, section 4.2; plan part lit-3).
--
-- amemo no longer copies a file it cites: it records where the file lies and reads it there. Eight local tables
-- (amemo/sync_schema.py: LOCAL): they are never synchronised and never go into a bundle; a backup carries them as
-- rows of the base. No foreign key leads to the tables of other parts (keys, people, network).
--
-- The one change to an existing table: object_text gets the trigger amemo_text_guard. The old meaning of the table
-- («a cache, it can be cleared») is a comment line in the applied 0002 and stays there. The new meaning is this one:
-- object_text is no longer a cache. Without a copy of the file the text of its pages is the only proof of a quote,
-- so UPDATE, DELETE and TRUNCATE are refused unless the session turned on amemo.text_forget (set_config(..., true),
-- local to one transaction): a new reading of the same bytes, removing the copy of a disconnected cloud crystal,
-- «Забыть текст».
-- No COMMENT ON: restore runs pg_restore with --no-comments (amemo/backup.py).
--
-- Additive and instant: no existing row is rewritten, nothing is backfilled.

-- Where a version of a file lies. kind: path (a file on a disk of this computer), zotero, url. host is set only for
-- a path: win (C:/Docs/A.pdf — drive letter upper case, forward slashes, NFC; compared without case), wsl
-- (<distribution>:/home/me/a.pdf), posix (a path as is, on a machine without Windows). value is the place in the form
-- that does not depend on the side; key is the form it is compared by. One live row per kind and key. n is the
-- version amemo saw at this place (empty for url); it changes when the file changed in place. added_by: person:<uid>,
-- import, zotero, restore, or the agent that cited the file.
CREATE TABLE object_place (
    id         uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    object_id  uuid NOT NULL REFERENCES object (id),
    n          integer,
    kind       text NOT NULL CHECK (kind = ANY (ARRAY['path', 'zotero', 'url'])),
    host       text CHECK (host = ANY (ARRAY['win', 'wsl', 'posix'])),
    value      text NOT NULL CHECK (value <> ''),
    key        text NOT NULL CHECK (key <> ''),
    size       bigint CHECK (size >= 0),
    mtime_ns   bigint,
    added_by   text,
    added_at   timestamptz NOT NULL,
    seen_at    timestamptz,
    gone_at    timestamptz,
    FOREIGN KEY (object_id, n) REFERENCES object_version (object_id, n),
    CHECK ((kind = 'path') = (host IS NOT NULL)),
    CHECK ((kind = 'url') = (n IS NULL))
);
CREATE UNIQUE INDEX object_place_live ON object_place (kind, key) WHERE gone_at IS NULL;
CREATE INDEX object_place_version ON object_place (object_id, n);

-- A copy in the store, by content. layout: object (copies of the earlier layout, one store object per amemo object)
-- or digest (new ones: one store object per digest). origin: before (made before this release), press («Хранить
-- копию»), bundle, backup, fetched (from a cloud crystal), attachment.
CREATE TABLE object_copy (
    digest     text PRIMARY KEY,
    layout     text NOT NULL CHECK (layout = ANY (ARRAY['object', 'digest'])),
    object_id  uuid,
    n          integer,
    origin     text NOT NULL CHECK (origin = ANY (ARRAY['before', 'press', 'bundle', 'backup', 'fetched', 'attachment'])),
    kept_at    timestamptz NOT NULL,
    kept_by    text,
    CHECK (layout <> 'object' OR (object_id IS NOT NULL AND n IS NOT NULL))
);

-- What amemo learnt from the bytes of a digest. text_hash: the text as read; text_norm: the normalised text (NFC,
-- folded spaces and hyphens); reader, reader_version: what read it; labels: page labels of a PDF; md5: to compare
-- with Zotero; info: PDF and XMP properties as read; read_pages: pages whose text is already read. Only pages goes
-- on the wire, next to the version of the file, never in a body. forgotten_at: the person forgot the text of this
-- digest; while it is set, the text of its pages is read only into memory.
CREATE TABLE object_facts (
    digest          text PRIMARY KEY,
    pages           integer CHECK (pages >= 0),
    text_hash       text,
    text_norm       text,
    reader          text,
    reader_version  text,
    labels          jsonb,
    md5             text,
    info            jsonb,
    read_pages      jsonb,
    read_at         timestamptz,
    forgotten_at    timestamptz
);

-- Files that wait for a place (bytes without a path: dropped, picked in a browser, captured). The bytes themselves
-- lie in the state folder, held/<digest>.
CREATE TABLE object_held (
    digest   text PRIMARY KEY,
    name     text NOT NULL,
    size     bigint NOT NULL CHECK (size >= 0),
    source   text NOT NULL CHECK (source = ANY (ARRAY['drop', 'picker', 'capture'])),
    held_at  timestamptz NOT NULL
);

-- Digests with the same text for quoting; same_as is the earliest of the group.
CREATE TABLE object_text_equal (
    digest   text PRIMARY KEY,
    same_as  text NOT NULL,
    CHECK (digest <> same_as)
);
CREATE INDEX object_text_equal_same_as ON object_text_equal (same_as);

-- A row is there: the box «Для AI» is ticked for this object.
CREATE TABLE object_agents (
    object_id   uuid PRIMARY KEY REFERENCES object (id),
    allowed_at  timestamptz NOT NULL,
    by          text
);

-- A program asked for a file by its path. At most one open request per path and at most 20 open requests.
CREATE TABLE file_request (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    path        text NOT NULL CHECK (path <> ''),
    host        text NOT NULL CHECK (host = ANY (ARRAY['win', 'wsl', 'posix'])),
    agent       text,
    asked_at    timestamptz NOT NULL,
    state       text NOT NULL DEFAULT 'open' CHECK (state = ANY (ARRAY['open', 'accepted', 'declined'])),
    decided_at  timestamptz,
    CHECK ((state = 'open') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX file_request_open ON file_request (host, path) WHERE state = 'open';

CREATE FUNCTION amemo_file_request_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.state <> 'open' THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF OLD.state = 'open' THEN
            RETURN NEW;
        END IF;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('amemo_file_request_open'));
    IF (SELECT count(*) FROM file_request WHERE state = 'open') >= 20 THEN
        RAISE EXCEPTION 'amemo: открытых запросов файла не больше 20';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER file_request_open_limit BEFORE INSERT OR UPDATE OF state ON file_request
    FOR EACH ROW EXECUTE FUNCTION amemo_file_request_open();

-- Work with a count and a «Стоп» button: adding a folder, checking files, reading Zotero and others. The row lets the
-- work stop and go on after a restart. Not the table task: that one holds tasks for agents (amemo/tasks.py).
CREATE TABLE doc_job (
    id           uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    kind         text NOT NULL CHECK (kind <> ''),
    state        text NOT NULL CHECK (state = ANY (ARRAY['running', 'stopped', 'done', 'failed'])),
    total        integer CHECK (total >= 0),
    done         integer NOT NULL DEFAULT 0 CHECK (done >= 0),
    failed       integer NOT NULL DEFAULT 0 CHECK (failed >= 0),
    cursor       jsonb,
    params       jsonb,
    by           text,
    started_at   timestamptz NOT NULL,
    stopped_at   timestamptz,
    finished_at  timestamptz
);
CREATE UNIQUE INDEX doc_job_running ON doc_job (kind) WHERE state = 'running';

-- object_text is no longer a cache (see the top of this file): the text of the pages of a digest is replaced only in
-- the transaction of a new successful reading of the same bytes, and removed only by a press of the person or with
-- the copy of a disconnected cloud crystal, when no version keeps its digest. Each of them turns amemo.text_forget on.
CREATE FUNCTION amemo_text_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF coalesce(current_setting('amemo.text_forget', true), '') <> 'on' THEN
        RAISE EXCEPTION 'amemo: % в таблице % — только с настройкой amemo.text_forget: текст страниц не кэш',
            TG_OP, TG_TABLE_NAME;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER amemo_text_guard BEFORE UPDATE OR DELETE ON object_text
    FOR EACH ROW EXECUTE FUNCTION amemo_text_guard();
-- TRUNCATE is a deletion the row trigger does not see (0001): the same refusal, as a statement trigger.
CREATE TRIGGER amemo_text_guard_truncate BEFORE TRUNCATE ON object_text
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_text_guard();
