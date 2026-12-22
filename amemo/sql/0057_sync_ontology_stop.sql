-- The exchange stopped because the server's ontology changed while this device had changes it had not sent. The
-- owner decides: take the server's schema (the changes keep their own pin and go to the server for its check) or
-- wait. Until then the exchange stays stopped in this state.
ALTER TABLE remote DROP CONSTRAINT remote_sync_state_check;
ALTER TABLE remote ADD CONSTRAINT remote_sync_state_check CHECK (sync_state IN ('in_sync', 'partial', 'offline',
    'revoked', 'other_server', 'detached', 'history_changed', 'format_newer', 'conflict', 'ontology_changed'));
