-- One checked address for answers in the panel. Local only, left out of backups like keeper_account.
CREATE TABLE own_model (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    address text NOT NULL,
    secret text NOT NULL,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 156),
    result text NOT NULL CHECK (result IN ('answers', 'no_search')),
    checked_at timestamptz NOT NULL,
    active boolean NOT NULL DEFAULT true
);

-- A later change of model must not change what an old answer says about searching.
ALTER TABLE agent_chat_turn ADD COLUMN without_search boolean NOT NULL DEFAULT false;
