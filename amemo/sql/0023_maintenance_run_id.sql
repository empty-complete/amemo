-- Maintenance runs use the same UUIDv7 allocator and seed as other records.
ALTER TABLE maintenance_run ADD CONSTRAINT maintenance_run_uuid7
    CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]');
