-- The confirmed molecule and its private chat receipt commit together. Old exchanges have no proposal.
ALTER TABLE agent_chat_turn
    ADD COLUMN grouping jsonb,
    ADD COLUMN applied_molecule uuid REFERENCES molecule (id),
    ADD CHECK (applied_molecule IS NULL OR grouping IS NOT NULL);
