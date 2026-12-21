-- Local execution ledger. Credentials are attempt-local and never stored here.
CREATE TABLE catalyst_app_lease (
    owner text PRIMARY KEY,
    holder uuid NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL
);
CREATE TABLE catalyst_settings (
    owner text PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 0,
    policy jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE catalyst_job (
    id uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    owner text NOT NULL REFERENCES catalyst_settings,
    thread text NOT NULL,
    intent text NOT NULL,
    context jsonb NOT NULL,
    snapshot jsonb NOT NULL,
    limits jsonb NOT NULL,
    plan jsonb NOT NULL,
    work_key text NOT NULL,
    retry_at timestamptz,
    wait_for_reset boolean NOT NULL DEFAULT false,
    proposal jsonb,
    denials jsonb NOT NULL DEFAULT '[]',
    deadline timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '1 day'),
    state text NOT NULL DEFAULT 'queued' CHECK (state IN
        ('queued','running','completed','waiting_user','waiting_budget','paused','interrupted','partial','failed','cancelled')),
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX catalyst_job_ready ON catalyst_job (created_at) WHERE state IN ('queued','running');
CREATE TABLE catalyst_request (
    owner text NOT NULL,
    client_key text NOT NULL,
    fingerprint text NOT NULL,
    job uuid NOT NULL REFERENCES catalyst_job ON DELETE CASCADE,
    receipt jsonb NOT NULL,
    PRIMARY KEY (owner, client_key)
);
CREATE TABLE catalyst_step (
    attempt_id uuid PRIMARY KEY,
    job uuid NOT NULL REFERENCES catalyst_job ON DELETE CASCADE,
    step text NOT NULL,
    attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 3),
    role text NOT NULL,
    app_session uuid NOT NULL,
    lease_until timestamptz NOT NULL,
    status text NOT NULL CHECK (status IN ('running','completed','interrupted','failed')),
    uncertain boolean NOT NULL,
    dispatched boolean NOT NULL DEFAULT false,
    reason text,
    response jsonb,
    result jsonb,
    UNIQUE (job,step,attempt)
);
CREATE TABLE catalyst_decision (
    job uuid NOT NULL REFERENCES catalyst_job ON DELETE CASCADE,
    action_key text NOT NULL,
    fingerprint text NOT NULL,
    receipt jsonb NOT NULL,
    PRIMARY KEY (job, action_key)
);
CREATE TABLE catalyst_usage (
    attempt_id uuid NOT NULL REFERENCES catalyst_step ON DELETE CASCADE,
    billing_event text NOT NULL,
    connection_id text NOT NULL,
    client text NOT NULL,
    requested_model text,
    observed_model text,
    effort text,
    cost bigint CHECK (cost >= 0),
    tokens bigint CHECK (tokens >= 0),
    calls bigint CHECK (calls >= 0),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (attempt_id,billing_event)
);
CREATE INDEX catalyst_usage_recorded ON catalyst_usage(recorded_at);
