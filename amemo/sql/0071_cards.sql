-- Document cards (literature design, section 4.3; plan part lit-12a). A record of kind document gets a bib block in
-- its body (amemo_v1.yaml); these tables hold what is derived from it or kept beside it on this computer. The file is
-- written whole now: a correction takes a number 0076-0079. Additive only: no existing row changes.
--
-- The atom references cascade: disconnecting from a server deletes the records of its copy (amemo.sync.purge), and
-- their keys, names, raw entries and proposals go with them.

-- identifiers of a card, normalized (DOI in lower case without the address, ISBN as ISBN-13, arXiv without the
-- version, a standard with its year, a patent with country and kind, for title: title, year and first surname);
-- trusted: the origin of the value is a trusted one (design 5.8). Derived from the body (amemo/sync_schema.py: DERIVED)
CREATE TABLE card_key (
    atom_id  uuid NOT NULL REFERENCES atom (id) ON DELETE CASCADE,
    kind     text NOT NULL CHECK (kind IN ('doi', 'isbn', 'arxiv', 'number', 'patent', 'title')),
    value    text NOT NULL CHECK (value <> ''),
    origin   text,
    trusted  boolean NOT NULL DEFAULT false,
    PRIMARY KEY (atom_id, kind, value)
);
CREATE INDEX card_key_value ON card_key (kind, value);

-- every name a card had: its label, earlier labels, labels from an import, labels of a merged card. One name may
-- belong to two cards, so the key is the pair; main is the current label
CREATE TABLE cite_key (
    key       text NOT NULL CHECK (key <> ''),
    atom_id   uuid NOT NULL REFERENCES atom (id) ON DELETE CASCADE,
    main      boolean NOT NULL DEFAULT false,
    origin    text NOT NULL CHECK (origin IN ('made', 'person', 'import', 'merge')),
    added_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (key, atom_id)
);
CREATE UNIQUE INDEX cite_key_main_key ON cite_key (key) WHERE main;
CREATE UNIQUE INDEX cite_key_main_atom ON cite_key (atom_id) WHERE main;

-- the entry as it came: a RIS block, a .bib entry, CSL-JSON, a Zotero item, an answer of a service, PDF properties.
-- Append only: what any translation lost can be recovered from here
CREATE TABLE card_raw (
    id           uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    atom_id      uuid NOT NULL REFERENCES atom (id) ON DELETE CASCADE,
    format       text NOT NULL CHECK (format IN ('ris', 'bibtex', 'csl', 'zotero', 'doi', 'crossref', 'arxiv',
                                                 'openlibrary', 'pdf')),
    body         text NOT NULL,
    received_at  timestamptz NOT NULL DEFAULT now(),
    agent        text
);
CREATE INDEX card_raw_atom ON card_raw (atom_id);

CREATE FUNCTION amemo_card_raw_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'amemo: card_raw keeps an entry as it came; it is not changed';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER card_raw_append_only BEFORE UPDATE ON card_raw
    FOR EACH ROW EXECUTE FUNCTION amemo_card_raw_append_only();

-- a proposal for a card: per field the value, its Latin form and its origin as one whole; it may also carry tags
-- (not a bib field, never in the body). Accepting it goes the usual way of a revision and of tags
CREATE TABLE card_proposal (
    id           uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    atom_id      uuid NOT NULL REFERENCES atom (id) ON DELETE CASCADE,
    revision_id  uuid,
    origin       text NOT NULL,
    fields       jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object'),
    state        text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'declined', 'stale')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    decided_at   timestamptz,
    decided_by   text,
    CHECK ((state = 'open') = (decided_at IS NULL))
);
CREATE INDEX card_proposal_open ON card_proposal (atom_id) WHERE state = 'open';

-- what a cloud crystal requires from its clients (design 10.5); a team server only
CREATE TABLE sync_need (
    crystal  uuid NOT NULL,
    need     text NOT NULL CHECK (need IN ('cards', 'files_optional')),
    since    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (crystal, need)
);
