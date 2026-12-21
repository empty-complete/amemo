-- Catalyst in the chat answers «найди дубликаты» with the pairs it found (G19, duplicates spec «Интерфейс»).
-- The pairs the owner saw are kept with the turn, like the statistics snapshot, so an older answer keeps its cards.
ALTER TABLE agent_chat_turn
    DROP CONSTRAINT agent_chat_turn_task_check,
    ADD CONSTRAINT agent_chat_turn_task_check CHECK (task IN ('ask', 'statistics', 'organize', 'duplicates')),
    ADD COLUMN duplicates jsonb;
