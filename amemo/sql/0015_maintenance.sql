-- Background maintenance (plan 2026-12-04-amemo-linking-agents, amemo/maintenance/runs.py): one singleton pass per
-- vault that runs a linker and then a reviewer agent. maintenance_state is a single row: the owner's switches, the
-- checkpoint (NULL — the next pass is a backfill), the lease of the runner that holds the pass, and the last result.
-- maintenance_run is one attested agent process. run_credential holds only the sha256 of a one-run Bearer secret;
-- the secret itself is never stored, logged or backed up.

CREATE TABLE maintenance_state (
    id            smallint PRIMARY KEY CHECK (id = 1),
    enabled       boolean NOT NULL DEFAULT false,
    paused        boolean NOT NULL DEFAULT false,
    linker        text CHECK (linker ~ '^[a-z0-9-]+:[a-z0-9][a-z0-9._-]*$'),    -- client:exact-model; NULL — default
    reviewer      text CHECK (reviewer ~ '^[a-z0-9-]+:[a-z0-9][a-z0-9._-]*$'),
    checkpoint    timestamptz,
    holder        text,
    held_until    timestamptz,
    last_started_at timestamptz,
    last_run_at   timestamptz,
    last_success  timestamptz,
    last_result   text CHECK (last_result IN ('done', 'failed', 'skipped', 'refused', 'paused', 'lease_held')),
    last_reasons  jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(last_reasons) = 'array'),
    CHECK ((holder IS NULL) = (held_until IS NULL))
);
INSERT INTO maintenance_state (id) VALUES (1);

CREATE TABLE maintenance_run (
    id               uuid PRIMARY KEY,
    role             text NOT NULL CHECK (role IN ('linker', 'reviewer')),
    client           text NOT NULL CHECK (client <> ''),
    requested_model  text,
    observed_model   text,
    model_source     text NOT NULL DEFAULT 'unknown' CHECK (model_source IN ('observed', 'claimed', 'unknown')),
    evidence_sha256  text CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
    interval_start   timestamptz,                 -- the checkpoint the run started from; NULL — backfill
    interval_end     timestamptz,                 -- the window end, before every then-open transaction
    scan_cursor      text,                        -- server-side position of the linker's scan of the window
    scan_seen        integer NOT NULL DEFAULT 0,
    scan_complete_at timestamptz,                 -- the whole window was paged; required to move the checkpoint
    flags            text[] NOT NULL DEFAULT '{}',
    state            text NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'done', 'failed', 'skipped')),
    reason           text,
    started_at       timestamptz NOT NULL DEFAULT now(),
    finished_at      timestamptz,
    CHECK ((state = 'running') = (finished_at IS NULL))
);
CREATE INDEX maintenance_run_recent ON maintenance_run (started_at DESC);
CREATE INDEX maintenance_run_running ON maintenance_run (id) WHERE state = 'running';

CREATE TABLE run_credential (
    hash        text PRIMARY KEY CHECK (hash ~ '^sha256:[0-9a-f]{64}$'),
    run_id      uuid NOT NULL REFERENCES maintenance_run (id) ON DELETE CASCADE,
    role        text NOT NULL CHECK (role IN ('linker', 'reviewer')),
    issued_at   timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    revoked_at  timestamptz,
    CHECK (expires_at <= issued_at + interval '6 hours')
);
CREATE INDEX run_credential_run ON run_credential (run_id);
