-- Local conversation attachments. Only receipts here, never the bytes or extracted pages.
ALTER TABLE agent_chat_turn ADD COLUMN files jsonb;
ALTER TABLE catalyst_turn_job ADD COLUMN files jsonb;
