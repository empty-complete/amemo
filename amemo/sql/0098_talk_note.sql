-- A note out of a talk with Catalyst (a20, amemo/agents/chat_note.py). It never leaves this computer.
-- offer — {id, how, title, text, links: [{ref, label}], crystal, folder, left, open, times}: what stands on the card;
-- open — its record was taken back, the card waits again; times — how many records it has become;
-- offer_record — the record it became. cut — the person stopped the answer after its first words, they stand here.
ALTER TABLE agent_chat_turn
    ADD COLUMN offer jsonb,
    ADD COLUMN offer_record uuid REFERENCES atom (id) ON DELETE SET NULL,
    ADD COLUMN cut boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT agent_chat_turn_offer CHECK (offer_record IS NULL OR offer IS NOT NULL);

-- helped — Catalyst put the words of this package together, the person read them and pressed: its record says so
-- for good, also when the talk is gone. Its how stays empty until the package leaves for a server.
ALTER TABLE written_here
    ALTER COLUMN how DROP NOT NULL,
    ADD COLUMN helped boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT written_here_says CHECK (how IS NOT NULL OR helped);
