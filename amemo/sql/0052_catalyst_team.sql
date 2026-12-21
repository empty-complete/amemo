-- Owner-local settings. Git stores portable definitions, never these bindings or approvals.
CREATE TABLE catalyst_team (
    owner text PRIMARY KEY,
    generation bigint NOT NULL DEFAULT 0,
    head text,
    config jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE catalyst_role_state (
    owner text NOT NULL REFERENCES catalyst_team,
    role_id text NOT NULL,
    alias text,
    pinned boolean NOT NULL DEFAULT false,
    archived boolean NOT NULL DEFAULT false,
    connection_id text,
    read_selected boolean NOT NULL DEFAULT false,
    job_id uuid REFERENCES catalyst_job ON DELETE CASCADE,
    expires_at timestamptz,
    created timestamptz NOT NULL DEFAULT now(),
    last_used timestamptz,
    definition jsonb,
    PRIMARY KEY (owner, role_id),
    CHECK ((definition IS NULL) = (expires_at IS NULL))
);
CREATE TABLE catalyst_team_preview (
    owner text NOT NULL REFERENCES catalyst_team,
    id uuid NOT NULL CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    generation bigint NOT NULL,
    proposal jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
    PRIMARY KEY (owner,id)
);
CREATE TABLE catalyst_team_commit (
    owner text NOT NULL REFERENCES catalyst_team,
    generation bigint NOT NULL,
    sha text NOT NULL,
    summary text NOT NULL,
    PRIMARY KEY (owner,generation)
);
