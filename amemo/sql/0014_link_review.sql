-- Link review lifecycle (spec 2026-12-04-amemo-agent-linking-policy, «Контракт обхода и проверки»; amemo/link_review.py).
-- A machine edge between two atoms is first a typed proposal pinned to two exact revisions, with a quote from each.
-- A reviewer run stages a verdict; the trusted runner seals both runs with their model evidence (link_run) and only
-- then is the verdict applied, publishing at most one active link row. Run ids carry no foreign key here so this
-- migration applies before 0015 (maintenance runs), which may add them.

-- A sealed run can no longer write here. The columns copy what the runner passed when sealing; publication reads
-- the runner's own finished run record (maintenance_run, 0015) unless a caller injects another evidence reader.
CREATE TABLE link_run (
    run_id           uuid PRIMARY KEY,
    role             text NOT NULL CHECK (role IN ('linker', 'reviewer')),
    client           text,
    requested_model  text,
    model            text,
    model_source     text NOT NULL CHECK (model_source IN ('observed', 'claimed', 'unknown')),
    evidence_sha256  text,
    completed_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE link_proposal (
    id                     uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    rel_scheme             text NOT NULL DEFAULT 'rel' CHECK (rel_scheme = 'rel'),
    rel                    text NOT NULL CHECK (rel IN ('answers', 'refines', 'example_of', 'depends_on',
                                                        'contradicts', 'see_also')),
    src_atom               uuid NOT NULL,
    src_revision           integer NOT NULL,
    src_quote              text NOT NULL CHECK (src_quote <> ''),
    src_start              integer NOT NULL CHECK (src_start >= 0),
    src_end                integer NOT NULL,
    dst_atom               uuid NOT NULL,
    dst_revision           integer NOT NULL,
    dst_quote              text NOT NULL CHECK (dst_quote <> ''),
    dst_start              integer NOT NULL CHECK (dst_start >= 0),
    dst_end                integer NOT NULL,
    reason                 text NOT NULL CHECK (reason <> ''),
    rules_version          text NOT NULL CHECK (rules_version <> ''),
    origin                 text NOT NULL CHECK (origin IN ('linker', 'counter')),
    parent_id              uuid REFERENCES link_proposal (id),
    proposer_run_id        uuid NOT NULL,
    proposer_model         text,
    proposer_model_source  text NOT NULL CHECK (proposer_model_source IN ('observed', 'claimed', 'unknown')),
    state                  text NOT NULL DEFAULT 'pending' CHECK (state IN (
                               'pending', 'published', 'rejected', 'stale', 'withdrawn', 'countered')),
    pending_reason         text,
    claimed_by             uuid,
    claimed_until          timestamptz,
    link_id                uuid REFERENCES link (id),
    link_created           boolean NOT NULL DEFAULT false,
    created_at             timestamptz NOT NULL DEFAULT now(),
    decided_at             timestamptz,
    FOREIGN KEY (rel_scheme, rel) REFERENCES concept (scheme, code),
    FOREIGN KEY (src_atom, src_revision) REFERENCES atom_revision (atom_id, n),
    FOREIGN KEY (dst_atom, dst_revision) REFERENCES atom_revision (atom_id, n),
    CHECK (src_atom <> dst_atom),
    CHECK (src_end > src_start AND dst_end > dst_start),
    CHECK (rel NOT IN ('contradicts', 'see_also') OR src_atom < dst_atom),
    CHECK ((claimed_by IS NULL) = (claimed_until IS NULL)),
    CHECK (state <> 'published' OR link_id IS NOT NULL),
    CHECK (link_id IS NULL OR state IN ('published', 'stale', 'withdrawn')),
    CHECK ((origin = 'counter') = (parent_id IS NOT NULL)),
    UNIQUE (rel, src_atom, src_revision, dst_atom, dst_revision)
);
CREATE INDEX link_proposal_pending ON link_proposal (created_at) WHERE state = 'pending';
CREATE INDEX link_proposal_pair ON link_proposal (least(src_atom, dst_atom), greatest(src_atom, dst_atom));
CREATE INDEX link_proposal_link ON link_proposal (link_id) WHERE link_id IS NOT NULL;

-- Append-only history of reviewer verdicts. outcome: staged until both runs are sealed, then applied or void.
CREATE TABLE link_review (
    id                     uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    proposal_id            uuid NOT NULL REFERENCES link_proposal (id),
    reviewer_run_id        uuid NOT NULL,
    verdict                text NOT NULL CHECK (verdict IN ('accept', 'reject', 'defer', 'counter')),
    reason                 text NOT NULL CHECK (reason <> ''),
    counter                jsonb,
    outcome                text NOT NULL DEFAULT 'staged' CHECK (outcome IN ('staged', 'applied', 'void')),
    void_reason            text,
    reviewer_model         text,
    reviewer_model_source  text,
    counter_id             uuid REFERENCES link_proposal (id),
    link_id                uuid REFERENCES link (id),
    created_at             timestamptz NOT NULL DEFAULT now(),
    finalized_at           timestamptz,
    CHECK ((verdict = 'counter') = (counter IS NOT NULL)),
    CHECK ((outcome = 'void') = (void_reason IS NOT NULL)),
    CHECK ((outcome = 'staged') = (finalized_at IS NULL))
);
CREATE INDEX link_review_staged ON link_review (reviewer_run_id) WHERE outcome = 'staged';
CREATE INDEX link_review_proposal ON link_review (proposal_id);

-- Owner withdrawal: blocks republishing this relation between these permanent ids until the owner restores it.
CREATE TABLE link_veto (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    rel         text NOT NULL,
    a_atom      uuid NOT NULL REFERENCES atom (id),
    b_atom      uuid NOT NULL REFERENCES atom (id),
    owner       text NOT NULL REFERENCES agent (id) CHECK (owner LIKE 'person:%'),
    reason      text NOT NULL CHECK (reason <> ''),
    created_at  timestamptz NOT NULL DEFAULT now(),
    lifted_at   timestamptz,
    lifted_by   text REFERENCES agent (id),
    CHECK ((lifted_at IS NULL) = (lifted_by IS NULL)),
    CHECK (a_atom <> b_atom)
);
CREATE UNIQUE INDEX link_veto_active ON link_veto (rel, a_atom, b_atom) WHERE lifted_at IS NULL;
