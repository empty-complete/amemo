-- An owner can connect just a linker. A missing reviewer in this mode stays disconnected.
ALTER TABLE maintenance_state ADD COLUMN explicit_agents boolean NOT NULL DEFAULT false;

-- Local conversations are scoped to the login, slot and exact agent profile. Bundles do not contain chats.
CREATE TABLE agent_chat_turn (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    login text NOT NULL,
    slot text NOT NULL,
    profile text NOT NULL,
    client_key uuid NOT NULL,
    question text NOT NULL,
    answer text NOT NULL,
    sources jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (login, slot, profile, client_key)
);
CREATE INDEX agent_chat_history ON agent_chat_turn (login, slot, profile, id DESC);
