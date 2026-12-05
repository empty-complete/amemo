-- Existing conversations remain readable. Preserve the request kind for idempotent retries and the exact totals
-- the keeper saw, so an older answer never silently acquires today's statistics.
ALTER TABLE agent_chat_turn
    ADD COLUMN task text NOT NULL DEFAULT 'ask' CHECK (task IN ('ask', 'statistics', 'organize')),
    ADD COLUMN statistics jsonb;
