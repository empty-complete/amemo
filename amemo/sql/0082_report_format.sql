-- The format of a package's report in a column of its own. The report lies packed and may take hundreds of
-- kilobytes: to learn whether a package is an import or a tag rename (authorship, catalyst/credits), a list
-- unpacked it about four times for each of its records. The column is derived: every base, a member's and a
-- server's, makes its own at its own update, and the exchange never carries it (sync_schema), so other versions
-- notice nothing.
ALTER TABLE changeset ADD COLUMN report_format text GENERATED ALWAYS AS (check_report->>'format') STORED;

-- An import from before the mark amem.import/1 is known by the first revisions it wrote
-- (authorship._legacy_import). Without an index that question goes over the first revision of every record.
CREATE INDEX atom_revision_old_import ON atom_revision (changeset_id)
    WHERE n = 1 AND payload->'provenance' ? 'origin_base';

-- In a BEFORE trigger PostgreSQL has not computed the generated field of NEW yet (see 0054): compared, it would
-- refuse every change of changeset.person. The function also guards crystal_log (0032), which has no such column.
CREATE OR REPLACE FUNCTION amemo_changeset_person() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - ARRAY['person','report_format']) =
                            (to_jsonb(OLD) - ARRAY['person','report_format']) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'amemo: % в таблице % запрещено — записи не меняются и не удаляются', TG_OP, TG_TABLE_NAME;
END
$$;
