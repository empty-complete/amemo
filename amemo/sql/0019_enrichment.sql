-- Autonomous enrichment and the owner's kind override (spec 2026-12-04-amemo-personal-memory-design, «Периодическая
-- таблица», «Расщепление», «Молекула»; amemo/enrichment.py). Atoms, revisions, splits (derived_op) and molecules
-- are the existing ones; these tables only add what they cannot say:
--
-- * kind_pin — the owner's durable choice of kind for one atom: automatic classification never overrides it;
-- * kind_event — append-only history of every kind change and pin (owner and machine), with the reason;
-- * enrich_proposal — one machine batch (classify several atoms, split one parent, group several atoms) pinned to
--   every input revision; identical batches are one decision (digest);
-- * enrich_review — a reviewer run's verdict, staged until the trusted runner seals both runs in link_run
--   (migration 0014); only then is the whole batch applied in one transaction.
-- Run ids carry no foreign key, like link_proposal: the runs are sealed later, in link_run.

CREATE TABLE kind_pin (
    atom_id    uuid PRIMARY KEY REFERENCES atom (id),
    kind       text NOT NULL,
    revision   integer NOT NULL,
    agent      text NOT NULL REFERENCES agent (id),
    reason     text,
    pinned_at  timestamptz NOT NULL,
    FOREIGN KEY (atom_id, revision) REFERENCES atom_revision (atom_id, n)
);

CREATE TABLE kind_event (
    id            uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    atom_id       uuid NOT NULL REFERENCES atom (id),
    action        text NOT NULL CHECK (action IN ('set', 'pin', 'unpin', 'auto')),
    before_kind   text NOT NULL,
    after_kind    text NOT NULL,
    revision      integer NOT NULL,
    agent         text NOT NULL REFERENCES agent (id),
    changeset_id  uuid REFERENCES changeset (id),
    proposal_id   uuid,
    reason        text,
    at            timestamptz NOT NULL
);
CREATE INDEX kind_event_atom ON kind_event (atom_id, at);

CREATE TABLE enrich_proposal (
    id                     uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    op                     text NOT NULL CHECK (op IN ('classify', 'split', 'group')),
    proposer_run_id        uuid NOT NULL,
    proposer_model         text,
    proposer_model_source  text CHECK (proposer_model_source IN ('observed', 'claimed', 'unknown')),
    inputs                 jsonb NOT NULL CHECK (jsonb_typeof(inputs) = 'array' AND jsonb_array_length(inputs) >= 1),
    atoms                  uuid[] NOT NULL,
    body                   jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
    digest                 text NOT NULL UNIQUE CHECK (digest ~ '^[0-9a-f]{64}$'),
    state                  text NOT NULL DEFAULT 'pending'
                           CHECK (state IN ('pending', 'applied', 'rejected', 'stale', 'withdrawn')),
    pending_reason         text,
    result                 jsonb,
    created_at             timestamptz NOT NULL DEFAULT now(),
    decided_at             timestamptz,
    CHECK ((state = 'pending') = (decided_at IS NULL))
);
CREATE INDEX enrich_proposal_atoms ON enrich_proposal USING gin (atoms);
CREATE INDEX enrich_proposal_open ON enrich_proposal (created_at) WHERE state = 'pending';

CREATE TABLE enrich_review (
    id                     uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    proposal_id            uuid NOT NULL REFERENCES enrich_proposal (id),
    reviewer_run_id        uuid NOT NULL,
    reviewer_model         text,
    reviewer_model_source  text CHECK (reviewer_model_source IN ('observed', 'claimed', 'unknown')),
    verdict                text NOT NULL CHECK (verdict IN ('accept', 'reject', 'defer')),
    reason                 text NOT NULL CHECK (btrim(reason) <> ''),
    outcome                text NOT NULL DEFAULT 'staged'
                           CHECK (outcome IN ('staged', 'applied', 'rejected', 'deferred', 'void')),
    void_reason            text,
    created_at             timestamptz NOT NULL DEFAULT now(),
    finalized_at           timestamptz,
    CHECK ((outcome = 'staged') = (finalized_at IS NULL))
);
-- one staged verdict per proposal: a second reviewer waits until the first is applied or voided
CREATE UNIQUE INDEX enrich_review_staged ON enrich_review (proposal_id) WHERE outcome = 'staged';
CREATE INDEX enrich_review_proposal ON enrich_review (proposal_id);

CREATE TRIGGER kind_event_immutable BEFORE UPDATE OR DELETE ON kind_event
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER kind_event_no_truncate BEFORE TRUNCATE ON kind_event
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();
