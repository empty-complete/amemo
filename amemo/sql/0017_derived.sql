-- Reversible split and named molecule membership (spec 2026-12-04-amemo-personal-memory-design, «Расщепление»,
-- «Молекула»; amemo/derived.py). Atoms, revisions, links and changesets are the existing ones: a split writes child
-- atoms through records.commit and never a parent revision; a molecule writes no links. These tables only pin what
-- the core schema cannot say: which exact parent revision and text span each child came from, and which atoms the
-- owner grouped under a name, with the history of every change. Rows are never deleted.

-- One owner-confirmed split of one parent revision. state: applied → undone (once). A second applied split of the
-- same parent revision is refused by the partial unique index, so a retry or a concurrent click adds no children.
CREATE TABLE derived_op (
    id                 uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    kind               text NOT NULL DEFAULT 'split' CHECK (kind = 'split'),
    parent_atom        uuid NOT NULL,
    parent_revision    integer NOT NULL,
    agent              text NOT NULL REFERENCES agent (id),
    reason             text,
    client_key         text UNIQUE CHECK (client_key ~ '^[A-Za-z0-9:_.-]{8,200}$'),
    digest             text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    state              text NOT NULL DEFAULT 'applied' CHECK (state IN ('applied', 'undone')),
    changeset_id       uuid NOT NULL REFERENCES changeset (id),
    undo_changeset_id  uuid REFERENCES changeset (id),
    undo_report        jsonb,
    created_at         timestamptz NOT NULL,
    undone_at          timestamptz,
    FOREIGN KEY (parent_atom, parent_revision) REFERENCES atom_revision (atom_id, n),
    CHECK ((state = 'undone') = (undo_changeset_id IS NOT NULL)),
    CHECK ((undo_changeset_id IS NULL) = (undone_at IS NULL) AND (undone_at IS NULL) = (undo_report IS NULL))
);
CREATE UNIQUE INDEX derived_op_applied ON derived_op (parent_atom, parent_revision) WHERE state = 'applied';
CREATE INDEX derived_op_parent ON derived_op (parent_atom);

-- A child atom and the exact span of the parent revision text (link_review.revision_text) it was made from.
CREATE TABLE derived_part (
    op_id       uuid NOT NULL REFERENCES derived_op (id),
    position    integer NOT NULL CHECK (position >= 0),
    atom_id     uuid NOT NULL UNIQUE REFERENCES atom (id),
    span_start  integer NOT NULL CHECK (span_start >= 0),
    span_end    integer NOT NULL,
    quote       text NOT NULL CHECK (quote <> ''),
    PRIMARY KEY (op_id, position),
    CHECK (span_end > span_start)
);

-- A named group of atoms that are already connected. version grows with every change (optimistic concurrency).
CREATE TABLE molecule (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    name        text NOT NULL CHECK (btrim(name) <> ''),
    rationale   text NOT NULL CHECK (btrim(rationale) <> ''),
    state       text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'dissolved')),
    version     integer NOT NULL DEFAULT 1 CHECK (version >= 1),
    agent       text NOT NULL REFERENCES agent (id),
    client_key  text UNIQUE CHECK (client_key ~ '^[A-Za-z0-9:_.-]{8,200}$'),
    digest      text CHECK (digest ~ '^[0-9a-f]{64}$'),
    created_at  timestamptz NOT NULL,
    CHECK ((client_key IS NULL) = (digest IS NULL))
);

-- Membership spans: a row is open while removed_at is null. One atom may belong to many molecules.
CREATE TABLE molecule_member (
    molecule_id   uuid NOT NULL REFERENCES molecule (id),
    atom_id       uuid NOT NULL REFERENCES atom (id),
    added_by      uuid NOT NULL REFERENCES changeset (id),
    added_at      timestamptz NOT NULL,
    removed_by    uuid REFERENCES changeset (id),
    removed_at    timestamptz,
    CHECK ((removed_by IS NULL) = (removed_at IS NULL)),
    CHECK (removed_at IS NULL OR removed_at >= added_at)
);
CREATE UNIQUE INDEX molecule_member_open ON molecule_member (molecule_id, atom_id) WHERE removed_at IS NULL;
CREATE INDEX molecule_member_atom ON molecule_member (atom_id) WHERE removed_at IS NULL;

-- Append-only history of every molecule change; detail holds the before/after values and the reason.
CREATE TABLE molecule_event (
    id            uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    molecule_id   uuid NOT NULL REFERENCES molecule (id),
    version       integer NOT NULL,
    action        text NOT NULL CHECK (action IN ('create', 'add', 'remove', 'update', 'dissolve', 'restore')),
    detail        jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
    agent         text NOT NULL REFERENCES agent (id),
    changeset_id  uuid NOT NULL REFERENCES changeset (id),
    at            timestamptz NOT NULL,
    UNIQUE (molecule_id, version)
);

CREATE TRIGGER derived_part_immutable BEFORE UPDATE OR DELETE ON derived_part
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER molecule_event_immutable BEFORE UPDATE OR DELETE ON molecule_event
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER derived_part_no_truncate BEFORE TRUNCATE ON derived_part
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER molecule_event_no_truncate BEFORE TRUNCATE ON molecule_event
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();
