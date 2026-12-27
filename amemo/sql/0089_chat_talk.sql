-- The talk with Catalyst (a20): a question is kept from its start, an answer has its theme and its time.
-- A question without an answer has an empty answer. answered_at NULL: it is being answered, or the service stopped
-- before the answer; answered_at set: the person stopped it then. Older answers have no time of their own.
-- theme: the name of the section the exchange belongs to, from the tail of the same reply; NULL: not known.
ALTER TABLE agent_chat_turn
    ADD COLUMN theme text CHECK (char_length(theme) BETWEEN 1 AND 40),
    ADD COLUMN answered_at timestamptz;

-- The questions under the answer of a job, as agent_chat_turn.followups has them for an answer of the chat.
ALTER TABLE catalyst_turn_job ADD COLUMN followups jsonb;

-- From here on NULL means in both tables: the answer came without its questions and nobody asked for them yet.
-- What was answered before is never asked again.
UPDATE agent_chat_turn SET followups = '[]' WHERE followups IS NULL;
UPDATE catalyst_turn_job SET followups = '[]';
