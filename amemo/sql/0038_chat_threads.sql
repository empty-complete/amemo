-- Чаты с Каталистом: переписка делится на разговоры одного человека (login) и места (slot). Только локально:
-- не уходит на сервер команды и не участвует в синхронизации (amemo/sync_schema.py, local).
CREATE TABLE agent_chat_thread (
    id uuid PRIMARY KEY,
    login text NOT NULL,
    slot text NOT NULL,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_chat_thread_recent ON agent_chat_thread (login, slot, updated_at DESC);

-- Прежняя единая переписка человека становится его первым чатом; заголовок — первый вопрос, сокращённый.
ALTER TABLE agent_chat_turn
    ADD COLUMN thread uuid REFERENCES agent_chat_thread (id) ON DELETE CASCADE,
    ADD COLUMN followups jsonb;

INSERT INTO agent_chat_thread (id, login, slot, title, created_at, updated_at)
SELECT gen_random_uuid(), login, slot,
       coalesce(nullif(btrim(left(btrim(regexp_replace((array_agg(question ORDER BY id))[1], '\s+', ' ', 'g')), 60)),
                       ''), '…'),
       min(created_at), max(created_at)
FROM agent_chat_turn GROUP BY login, slot;

-- В этот момент у каждой пары (login, slot) ровно один чат.
UPDATE agent_chat_turn t SET thread = th.id FROM agent_chat_thread th WHERE th.login = t.login AND th.slot = t.slot;

ALTER TABLE agent_chat_turn ALTER COLUMN thread SET NOT NULL;
CREATE INDEX agent_chat_thread_turns ON agent_chat_turn (thread, id);
