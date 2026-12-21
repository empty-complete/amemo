-- Source bytes are immutable. Provenance belongs to the branch revision: two
-- crystal.lock files may name the same bytes from different sources.
CREATE TABLE ontology_snapshot (
    digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
    artifact bytea NOT NULL,
    templates jsonb NOT NULL
);
ALTER TABLE import_history ADD COLUMN origin_revision uuid,
    ADD COLUMN ontology_digest text REFERENCES ontology_snapshot,
    ADD COLUMN origin_credit jsonb;
CREATE UNIQUE INDEX import_history_revision ON import_history(origin_base,origin_revision);
CREATE TABLE ontology_code (
    snapshot text NOT NULL REFERENCES ontology_snapshot,
    scheme text NOT NULL,
    code text NOT NULL,
    internal text NOT NULL,
    body jsonb NOT NULL,
    origin text NOT NULL,
    PRIMARY KEY (snapshot, scheme, code)
);
CREATE TABLE crystal_ontology (
    crystal uuid PRIMARY KEY REFERENCES crystal ON DELETE CASCADE,
    snapshot text NOT NULL REFERENCES ontology_snapshot,
    generation bigint NOT NULL CHECK (generation > 0),
    lock jsonb NOT NULL
);
CREATE TABLE ontology_history (
    crystal uuid NOT NULL REFERENCES crystal ON DELETE CASCADE,
    generation bigint NOT NULL,
    snapshot text NOT NULL REFERENCES ontology_snapshot,
    lock jsonb NOT NULL,
    parent text REFERENCES ontology_snapshot,
    PRIMARY KEY (crystal,generation)
);
CREATE TABLE revision_ontology (
    revision uuid PRIMARY KEY REFERENCES atom_revision ON DELETE CASCADE,
    snapshot text NOT NULL REFERENCES ontology_snapshot
);
CREATE TABLE ontology_preview (
    id uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    crystal uuid NOT NULL REFERENCES crystal ON DELETE CASCADE,
    owner text NOT NULL,
    generation bigint NOT NULL,
    lock jsonb NOT NULL,
    artifact bytea NOT NULL,
    impact text NOT NULL,
    folder text,
    renames jsonb NOT NULL DEFAULT '{}'::jsonb,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes'
);
CREATE TRIGGER ontology_snapshot_immutable BEFORE UPDATE ON ontology_snapshot
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER ontology_code_immutable BEFORE UPDATE ON ontology_code
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();

CREATE FUNCTION amemo_record_ontology_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO ontology_history(crystal,generation,snapshot,lock,parent)
    VALUES (NEW.crystal, NEW.generation, NEW.snapshot, NEW.lock, OLD.snapshot);
    RETURN NULL;
END $$;
CREATE TRIGGER crystal_ontology_history AFTER INSERT OR UPDATE ON crystal_ontology
    FOR EACH ROW EXECUTE FUNCTION amemo_record_ontology_change();

-- Generated reference columns are computed after BEFORE triggers. The
-- writable relation and definition are still covered by the immutable check.
CREATE OR REPLACE FUNCTION amemo_link_retire() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        RAISE EXCEPTION 'amemo: связь нельзя удалить — только вывести из оборота';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['rel_reference','retired_at','retired_by']) IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['rel_reference','retired_at','retired_by']) THEN
        RAISE EXCEPTION 'amemo: связь нельзя изменить — только вывести из оборота';
    END IF;
    IF OLD.retired_at IS NOT NULL THEN
        RAISE EXCEPTION 'amemo: связь уже выведена из оборота';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION amemo_init_ontology() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO crystal_ontology(crystal,snapshot,generation,lock)
    SELECT NEW.id, value->'ontology'->>'sha256', 1, value FROM meta WHERE key='initial_crystal_lock';
    RETURN NULL;
END $$;
CREATE TRIGGER crystal_ontology_init AFTER INSERT ON crystal
    FOR EACH ROW EXECUTE FUNCTION amemo_init_ontology();

CREATE FUNCTION amemo_pin_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pin text;
BEGIN
    SELECT o.snapshot INTO STRICT pin FROM atom a JOIN crystal_ontology o ON o.crystal=a.crystal
        WHERE a.id=NEW.atom_id FOR SHARE OF o;
    INSERT INTO revision_ontology VALUES (NEW.id,pin);
    RETURN NULL;
END $$;
CREATE TRIGGER revision_ontology_pin AFTER INSERT ON atom_revision
    FOR EACH ROW EXECUTE FUNCTION amemo_pin_revision();

-- Keep public codes in the existing query projections and resolve only the
-- foreign key to a definition. This also keeps pre-0051 records readable.
ALTER TABLE atom ADD COLUMN kind_definition text;
ALTER TABLE atom ADD COLUMN kind_reference text GENERATED ALWAYS AS (coalesce(kind_definition,kind)) STORED;
ALTER TABLE atom DROP CONSTRAINT atom_kind_concept,
    ADD FOREIGN KEY (kind_scheme,kind_reference) REFERENCES concept(scheme,code);
ALTER TABLE link ADD COLUMN rel_definition text;
ALTER TABLE link ADD COLUMN rel_reference text GENERATED ALWAYS AS (coalesce(rel_definition,rel)) STORED;
ALTER TABLE link DROP CONSTRAINT link_rel_concept,
    ADD FOREIGN KEY (rel_scheme,rel_reference) REFERENCES concept(scheme,code);

CREATE FUNCTION amemo_definition_key(home uuid, vocabulary text, public_code text) RETURNS text
LANGUAGE sql STABLE AS $$
    SELECT c.internal FROM crystal_ontology o JOIN ontology_code c ON c.snapshot=o.snapshot
    WHERE o.crystal=home AND c.scheme=vocabulary AND c.code=public_code
$$;
CREATE FUNCTION amemo_atom_kind_definition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.kind_definition := amemo_definition_key(NEW.crystal,'kind',NEW.kind);
    IF NEW.kind_definition IS NULL THEN RAISE EXCEPTION 'unknown ontology kind' USING ERRCODE='23503'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER atom_kind_definition BEFORE INSERT OR UPDATE OF kind,crystal ON atom
    FOR EACH ROW EXECUTE FUNCTION amemo_atom_kind_definition();
CREATE FUNCTION amemo_link_rel_definition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.rel_definition := amemo_definition_key((SELECT crystal FROM atom WHERE id=NEW.src_atom),'rel',NEW.rel);
    IF NEW.rel_definition IS NULL THEN RAISE EXCEPTION 'unknown ontology relation' USING ERRCODE='23503'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER link_rel_definition BEFORE INSERT OR UPDATE OF rel,src_atom ON link
    FOR EACH ROW EXECUTE FUNCTION amemo_link_rel_definition();
