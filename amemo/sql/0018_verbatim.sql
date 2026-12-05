-- Exact strings of a revision as the author typed them (legacy requirement L1; amemo/verbatim.py).
-- The revision body stays canonical (canon c1: every string in NFC), so content_hash, search keys and older
-- backups and bundles keep their meaning. A string whose code points differ from its NFC form (for example
-- "e" + U+0301 typed on macOS or pasted from a PDF) is kept here under its path in the body ("body.ru",
-- "sources[0].quote"). The writer stores a path only when NFC of the string equals the body value at that path,
-- and readers apply it only on the same condition, so this table can never change what a record says.
-- One row per revision at most; most revisions have none. Rows are never changed or deleted, like revisions.
CREATE TABLE revision_verbatim (
    revision_id  uuid PRIMARY KEY CHECK (revision_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    target       text NOT NULL CHECK (target IN ('atom', 'entity')),
    strings      jsonb NOT NULL CHECK (jsonb_typeof(strings) = 'object' AND strings <> '{}'::jsonb)
);

CREATE FUNCTION amemo_verbatim_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.target = 'atom' AND NOT EXISTS (SELECT 1 FROM atom_revision WHERE id = NEW.revision_id)
       OR NEW.target = 'entity' AND NOT EXISTS (SELECT 1 FROM entity_revision WHERE id = NEW.revision_id) THEN
        RAISE EXCEPTION 'revision_verbatim: no % revision %', NEW.target, NEW.revision_id;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER revision_verbatim_revision BEFORE INSERT ON revision_verbatim
    FOR EACH ROW EXECUTE FUNCTION amemo_verbatim_revision();
CREATE TRIGGER revision_verbatim_immutable BEFORE UPDATE OR DELETE ON revision_verbatim
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER revision_verbatim_no_truncate BEFORE TRUNCATE ON revision_verbatim
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();
