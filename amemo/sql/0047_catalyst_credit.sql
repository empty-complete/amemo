-- The operation and review actors remain on the changeset and revision.
CREATE TABLE catalyst_credit (
    revision uuid PRIMARY KEY REFERENCES atom_revision(id) ON DELETE CASCADE,
    writer text,
    person jsonb,
    role text,
    observed_model text,
    effort text,
    restored_from uuid,
    run_id uuid REFERENCES maintenance_run(id) ON DELETE SET NULL
);
ALTER TABLE maintenance_run ADD COLUMN execution_effort text,
    ADD COLUMN writer_role text CHECK (writer_role ~ '^[a-z][a-z_-]{0,63}$');
-- Late model evidence must also reach replicas which already received the revision.
CREATE FUNCTION amemo_credit_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM meta WHERE key = 'team') THEN
        PERFORM pg_advisory_xact_lock(7020378912966311943);
        INSERT INTO sync_log(seq, tx, mark, kind, ref)
        VALUES (nextval('sync_seq'), pg_current_xact_id(), gen_random_uuid(), 'revision', NEW.revision);
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER catalyst_credit_sync AFTER UPDATE ON catalyst_credit
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_credit_sync();
CREATE INDEX catalyst_credit_run ON catalyst_credit(run_id) WHERE run_id IS NOT NULL;
