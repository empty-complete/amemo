-- Zotero, optional (literature design, sections 4.5 and 9; plan part lit-34a). Every table is local: this computer
-- only, rows of the backup, never sent. The file is written whole now: a correction takes a number 0076-0079.
-- Additive only: no existing row changes, a base of 0.1.0a18 opens after it.
--
-- Text and files of Zotero stay in Zotero's own storage: amemo keeps keys, versions, md5 and where a card came from,
-- and for a quote in a document from Zotero only the few words around it (quote_around).

-- a Zotero library the person ticked: library is «user» or «group:<id>». enabled: on the row «user» the switch of
-- the settings section (off by default: without it amemo sends Zotero no request at all); on a group row the tick of
-- that group. picked: keys of the ticked collections; whole: «Вся библиотека»; notes: «Заметки и выделения».
-- server_id and version: what the last reading saw (Zotero-Server-ID, Last-Modified-Version)
CREATE TABLE zotero_link (
    library    text PRIMARY KEY CHECK (library = 'user' OR library ~ '^group:[0-9]+$'),
    enabled    boolean NOT NULL DEFAULT false,
    server_id  text,
    version    integer CHECK (version >= 0),
    picked     jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(picked) = 'array'),
    whole      boolean NOT NULL DEFAULT false,
    notes      boolean NOT NULL DEFAULT false,
    read_at    timestamptz
);

-- an item of Zotero and the card it gave: one row per parent item and attachment (attachment_key is '' for an item
-- without an attachment, the item key for an attachment without a parent). md5 comes from Zotero before any file is
-- read: equal to object_facts.md5 of a known file it is that file (object_id, n), otherwise the object stays empty
-- until the file is first opened or quoted. trashed_at: the item lies in Zotero's trash; gone_at: Zotero no longer
-- has it (the card, its quotes and their surroundings stay). The file of a disconnected cloud copy leaves the row
-- empty again (ON DELETE SET NULL), it does not hold the purge
CREATE TABLE zotero_item (
    library         text NOT NULL,
    item_key        text NOT NULL CHECK (item_key ~ '^[A-Z0-9]{8}$'),
    attachment_key  text NOT NULL DEFAULT '' CHECK (attachment_key = '' OR attachment_key ~ '^[A-Z0-9]{8}$'),
    atom_id         uuid REFERENCES atom (id) ON DELETE SET NULL,
    object_id       uuid,
    n               integer,
    version         integer CHECK (version >= 0),
    md5             text CHECK (md5 IS NULL OR md5 ~ '^[0-9a-f]{32}$'),
    link_mode       text,
    path_seen       text,
    seen_at         timestamptz NOT NULL,
    trashed_at      timestamptz,
    gone_at         timestamptz,
    PRIMARY KEY (library, item_key, attachment_key),
    FOREIGN KEY (object_id, n) REFERENCES object_version (object_id, n) ON DELETE SET NULL,
    CHECK ((object_id IS NULL) = (n IS NULL))
);
CREATE INDEX zotero_item_md5 ON zotero_item (md5) WHERE md5 IS NOT NULL;
CREATE INDEX zotero_item_atom ON zotero_item (atom_id) WHERE atom_id IS NOT NULL;

-- a highlight of Zotero (design 9.5), read only with the tick «Заметки и выделения»; atom_id: the record made of it
CREATE TABLE zotero_annotation (
    library         text NOT NULL,
    annotation_key  text NOT NULL CHECK (annotation_key ~ '^[A-Z0-9]{8}$'),
    attachment_key  text NOT NULL CHECK (attachment_key ~ '^[A-Z0-9]{8}$'),
    kind            text,
    page_index      integer CHECK (page_index >= 0),
    page_label      text,
    sort_index      text,
    text            text,
    comment         text,
    color           text,
    author          text,
    version         integer CHECK (version >= 0),
    atom_id         uuid REFERENCES atom (id) ON DELETE SET NULL,
    seen_at         timestamptz NOT NULL,
    gone_at         timestamptz,
    PRIMARY KEY (library, annotation_key)
);

-- a card sent to Zotero (design 9.6): the row is written before the request, with the keys amemo names itself, so a
-- second «Отправить» after a broken connection asks for these keys and creates nothing twice. file: none, asked,
-- stored, linked, failed
CREATE TABLE zotero_sent (
    atom_id         uuid NOT NULL REFERENCES atom (id) ON DELETE CASCADE,
    library         text NOT NULL,
    item_key        text NOT NULL CHECK (item_key ~ '^[A-Z0-9]{8}$'),
    attachment_key  text CHECK (attachment_key IS NULL OR attachment_key ~ '^[A-Z0-9]{8}$'),
    file            text NOT NULL DEFAULT 'none' CHECK (file = ANY (ARRAY['none', 'asked', 'stored', 'linked',
                                                                             'failed'])),
    asked_at        timestamptz NOT NULL,
    sent_at         timestamptz,
    PRIMARY KEY (atom_id, library)
);

-- the words around a quote in a document from Zotero (design 7.3): Zotero keeps the text, amemo keeps at most 300
-- characters on each side. Like object_text it is no cache: changed or removed only with amemo.text_forget
CREATE TABLE quote_around (
    digest      text NOT NULL,
    quote_hash  text NOT NULL,
    page        integer NOT NULL CHECK (page >= 1),
    before      text NOT NULL DEFAULT '' CHECK (char_length(before) <= 300),
    after       text NOT NULL DEFAULT '' CHECK (char_length(after) <= 300),
    origin      text NOT NULL CHECK (origin = ANY (ARRAY['file', 'zotero'])),
    taken_at    timestamptz NOT NULL,
    PRIMARY KEY (digest, quote_hash, page)
);
CREATE TRIGGER amemo_text_guard BEFORE UPDATE OR DELETE ON quote_around
    FOR EACH ROW EXECUTE FUNCTION amemo_text_guard();
CREATE TRIGGER amemo_text_guard_truncate BEFORE TRUNCATE ON quote_around
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_text_guard();
