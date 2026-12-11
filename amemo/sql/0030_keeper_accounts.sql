-- Keeper accounts and memory (spec 2026-12-10-amemo-ui-polish-design, items 13 and 15).
-- keeper_account holds API-key accounts the owner added explicitly, per provider. The system login (the client's own
-- sign-in on this computer, for Claude the Claude Code subscription) has no row: it is the active account of a
-- provider while no row of that provider is active. secret is used only in a child's environment; it is never
-- returned by the service (only hint, its masked end), never logged, and never written into a backup dump
-- (amemo/backup.py NO_DATA), like run_credential.
CREATE TABLE keeper_account (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    provider    text NOT NULL CHECK (provider IN ('claude', 'openai')),
    label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
    secret      text NOT NULL CHECK (length(secret) BETWEEN 8 AND 400),
    hint        text NOT NULL,
    active      boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX keeper_account_active ON keeper_account (provider) WHERE active;

-- «The keeper may write its own notes» (default on): short conclusions, agreements with the owner and observations,
-- written as atoms authored by the keeper (amemo.authorship.KEEPER_AGENT). Off — the keeper's note tool is refused.
ALTER TABLE maintenance_state ADD COLUMN keeper_writes boolean NOT NULL DEFAULT true;
