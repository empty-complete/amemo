-- Keep 0051's resolved keys for revision checks, without publishing them as
-- vocabulary. Legacy (unversioned) records still reference the installed code.
CREATE TABLE ontology_reference (
    scheme text NOT NULL,
    internal text NOT NULL,
    PRIMARY KEY (scheme, internal)
);

INSERT INTO ontology_reference (scheme, internal)
SELECT scheme, internal FROM ontology_code WHERE scheme IN ('kind', 'rel')
UNION
SELECT scheme, code FROM concept WHERE scheme IN ('kind', 'rel');

ALTER TABLE atom
    ADD COLUMN library_kind text GENERATED ALWAYS AS
        (CASE WHEN kind_definition IS NULL OR kind_definition = kind THEN kind END) STORED,
    DROP CONSTRAINT atom_kind_scheme_kind_reference_fkey,
    ADD CONSTRAINT atom_library_kind_fk FOREIGN KEY (kind_scheme, library_kind) REFERENCES concept(scheme, code),
    ADD CONSTRAINT atom_ontology_kind_fk FOREIGN KEY (kind_scheme, kind_definition)
        REFERENCES ontology_reference(scheme, internal);
ALTER TABLE link
    ADD COLUMN library_rel text GENERATED ALWAYS AS
        (CASE WHEN rel_definition IS NULL OR rel_definition = rel THEN rel END) STORED,
    DROP CONSTRAINT link_rel_scheme_rel_reference_fkey,
    ADD CONSTRAINT link_library_rel_fk FOREIGN KEY (rel_scheme, library_rel) REFERENCES concept(scheme, code),
    ADD CONSTRAINT link_ontology_rel_fk FOREIGN KEY (rel_scheme, rel_definition)
        REFERENCES ontology_reference(scheme, internal);

-- In a BEFORE trigger PostgreSQL has not computed the generated NEW fields yet.
CREATE OR REPLACE FUNCTION amemo_link_retire() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        RAISE EXCEPTION 'amemo: связь нельзя удалить — только вывести из оборота';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['rel_reference','library_rel','retired_at','retired_by']) IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['rel_reference','library_rel','retired_at','retired_by']) THEN
        RAISE EXCEPTION 'amemo: связь нельзя изменить — только вывести из оборота';
    END IF;
    IF OLD.retired_at IS NOT NULL THEN
        RAISE EXCEPTION 'amemo: связь уже выведена из оборота';
    END IF;
    RETURN NEW;
END $$;

DELETE FROM concept WHERE origin='@snapshot';
ALTER TABLE concept ADD CONSTRAINT concept_public_code CHECK (NOT starts_with(code, '@snapshot/'));
