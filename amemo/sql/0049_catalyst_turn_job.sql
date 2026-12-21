-- Local dialogue history. The queue is excluded from backup; its links follow it.
CREATE TABLE catalyst_turn_job (
    thread uuid NOT NULL REFERENCES agent_chat_thread ON DELETE CASCADE,
    job uuid PRIMARY KEY REFERENCES catalyst_job ON DELETE CASCADE,
    ordinal integer NOT NULL CHECK (ordinal > 0),
    seen boolean NOT NULL DEFAULT false,
    UNIQUE (thread, ordinal)
);
CREATE TABLE catalyst_text_proposal (
    id uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    job uuid NOT NULL REFERENCES catalyst_turn_job(job) ON DELETE CASCADE,
    fingerprint text NOT NULL,
    plan jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '10 minutes'),
    receipt jsonb,
    UNIQUE(job, fingerprint)
);
