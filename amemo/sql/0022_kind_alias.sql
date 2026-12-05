-- Reviewed aliases of atom kinds (spec 2026-12-04-amemo-personal-memory-design, «Периодическая таблица»: a
-- maintenance agent may propose a definition or an alias with a version, applied after independent review;
-- amemo/enrichment.py, the define operation with alias_of). An alias is another code and name for one existing kind:
-- lookup resolves it to that kind, atoms keep their stored kind code, and nothing else in the registry changes.
-- Rows are never deleted: a rollback retires the alias and the same code may be proposed again later.

CREATE TABLE kind_alias (
    id              uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    alias           text NOT NULL CHECK (alias ~ '^[a-z][a-z0-9_]{1,63}$'),
    kind            text NOT NULL,
    label           jsonb NOT NULL CHECK (jsonb_typeof(label) = 'object'),
    proposal_id     uuid NOT NULL REFERENCES enrich_proposal (id),
    created_at      timestamptz NOT NULL,
    retired_at      timestamptz,
    retired_by      text REFERENCES agent (id),
    retired_reason  text,
    CHECK ((retired_at IS NULL) = (retired_by IS NULL)),
    CHECK (alias <> kind)
);
-- one live alias per code: a second proposal of the same code waits behind this index and is rejected
CREATE UNIQUE INDEX kind_alias_live ON kind_alias (alias) WHERE retired_at IS NULL;
CREATE INDEX kind_alias_kind ON kind_alias (kind) WHERE retired_at IS NULL;
