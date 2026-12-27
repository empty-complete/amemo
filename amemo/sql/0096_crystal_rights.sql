-- What an agent may do in each crystal: see nothing (deny), read (read), read and write (service). One table for
-- Catalyst and for the programs that call amemo; the person is never bound by it. amemo_right() is the one place that
-- answers: amemo/rights.py, the guard below and the tests ask only it. The epoch of catalyst_policy_epoch is not
-- touched here: the talk with Catalyst and the mark of his pass stay as they were.

-- cloud: connected to a server, or a copy of a cloud crystal that has not become own (crystal.mirror, 0059)
CREATE FUNCTION amemo_crystal_sort(target uuid) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN EXISTS (SELECT 1 FROM remote r WHERE r.crystal = target)
                  OR EXISTS (SELECT 1 FROM crystal c WHERE c.id = target AND c.mirror IS NOT NULL
                             AND coalesce(c.mirror->>'left', '') <> 'true')
           THEN 'cloud' ELSE 'own' END
$$;

CREATE TABLE crystal_right (
    owner     text NOT NULL CHECK (owner ~ '^person:[a-z0-9_.-]+$'),
    -- 'catalyst', a program (connections.PROGRAMS), '*' — every other program
    who       text NOT NULL CHECK (who = '*' OR who ~ '^[a-z0-9-]{1,40}$'),
    sort      text CHECK (sort IN ('own', 'cloud')),          -- a choice for all own or all cloud crystals
    crystal   uuid REFERENCES crystal (id),                   -- a choice for this one
    mode      text NOT NULL CHECK (mode IN ('deny', 'read', 'service')),
    chosen_at timestamptz,                                    -- NULL: carried over by this migration
    CHECK (num_nonnulls(sort, crystal) = 1),
    UNIQUE NULLS NOT DISTINCT (owner, who, sort, crystal)
);

-- the first answer wins: this one by name; the crystal by name for all programs; the group of this one; a folder of
-- the person bound to the crystal; the group for all programs; the rule — own crystals are written, cloud ones read
CREATE FUNCTION amemo_right_chosen(whose text, agent text, target uuid) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        (SELECT r.mode FROM crystal_right r WHERE r.owner = whose AND r.who = agent AND r.crystal = target),
        (SELECT r.mode FROM crystal_right r WHERE r.owner = whose AND r.who = '*' AND agent <> 'catalyst'
            AND r.crystal = target),
        (SELECT r.mode FROM crystal_right r WHERE r.owner = whose AND r.who = agent AND agent <> '*'
            AND r.sort = s.sort),
        (SELECT 'service' FROM project_trust t WHERE agent <> 'catalyst' AND t.crystal = target
            AND t.state = 'trusted' LIMIT 1),
        (SELECT r.mode FROM crystal_right r WHERE r.owner = whose AND r.who = '*' AND agent <> 'catalyst'
            AND r.sort = s.sort),
        CASE s.sort WHEN 'cloud' THEN 'read' ELSE 'service' END)
    FROM (SELECT amemo_crystal_sort(target) AS sort) s
$$;

-- what the server of the crystal allows this person; an own crystal has no such limit
CREATE FUNCTION amemo_right_server(target uuid) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT coalesce((SELECT amemo_catalyst_server_mode(r) FROM remote r WHERE r.crystal = target), 'service')
$$;

-- the choice, and never more than the server allows. deny < read < service is also their order as text
CREATE FUNCTION amemo_right(whose text, agent text, target uuid) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT least(amemo_right_chosen(whose, agent, target) COLLATE "C", amemo_right_server(target) COLLATE "C")
$$;

-- One setting governed both until now. «read» of a cloud crystal is copied too, though it equals the rule: without the
-- row a trusted folder would open what the person had closed for writing.
INSERT INTO crystal_right (owner, who, crystal, mode)
    SELECT p.owner, '*', p.crystal, p.mode FROM catalyst_policy p
    WHERE NOT (p.mode = 'service' AND amemo_crystal_sort(p.crystal) = 'own');
-- Catalyst never could write into a cloud crystal: that word is not carried over.
INSERT INTO crystal_right (owner, who, crystal, mode)
    SELECT p.owner, 'catalyst', p.crystal, p.mode FROM catalyst_policy p
    WHERE p.mode = 'deny' OR (p.mode = 'read' AND amemo_crystal_sort(p.crystal) = 'own');

ALTER TABLE catalyst_policy_epoch
    ADD COLUMN right_edits bigint NOT NULL DEFAULT 0 CHECK (right_edits >= 0),   -- a part of «version» only
    ADD COLUMN right_notice text CHECK (right_notice IN ('due', 'done'));   -- agents now only read cloud crystals
UPDATE catalyst_policy_epoch e SET right_notice = 'due' WHERE EXISTS (
    SELECT 1 FROM crystal c WHERE c.retired_at IS NULL AND amemo_crystal_sort(c.id) = 'cloud'
        AND NOT EXISTS (SELECT 1 FROM catalyst_policy p WHERE p.owner = e.owner AND p.crystal = c.id));
ALTER TABLE catalyst_policy DROP COLUMN mode;                                     -- «priority» stays
-- where a run of Catalyst may write; crystals keeps where it reads. NULL: a run before this migration, the same set
ALTER TABLE catalyst_run_scope ADD COLUMN writable uuid[];

-- The last net: a write of an agent into a crystal it may only read is refused by the database itself, whatever path
-- forgot to ask. amemo.writable is set by rights.using: empty — the person or the exchange, no limit; else the list
-- of crystals, '{}' — none. Only what changes a crystal is guarded: retiring old links and items of the review are
-- consequences of an edit elsewhere.
CREATE FUNCTION amemo_right_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    allowed uuid[] := current_setting('amemo.writable')::uuid[];
    target uuid;
BEGIN
    IF coalesce(current_setting('amemo.sync', true), '') = 'apply' THEN
        RETURN NEW;
    END IF;
    IF TG_TABLE_NAME = 'atom' THEN
        target := NEW.crystal;
        IF TG_OP = 'UPDATE' THEN
            IF NOT OLD.crystal = ANY (allowed) THEN
                target := OLD.crystal;
            END IF;
        END IF;
    ELSIF TG_TABLE_NAME = 'link' THEN
        SELECT a.crystal INTO target FROM atom a WHERE a.id = NEW.src_atom;
    ELSE
        SELECT a.crystal INTO target FROM atom a WHERE a.id = NEW.atom_id;
    END IF;
    IF target IS NOT NULL AND NOT target = ANY (allowed) THEN
        RAISE EXCEPTION 'amemo_right: %', target;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER right_atom_new BEFORE INSERT ON atom FOR EACH ROW
    WHEN (coalesce(current_setting('amemo.writable', true), '') <> '') EXECUTE FUNCTION amemo_right_guard();
CREATE TRIGGER right_atom_changed BEFORE UPDATE OF crystal, folder, kind, status ON atom FOR EACH ROW
    WHEN (coalesce(current_setting('amemo.writable', true), '') <> ''
          AND (OLD.crystal, OLD.folder, OLD.kind, OLD.status)
              IS DISTINCT FROM (NEW.crystal, NEW.folder, NEW.kind, NEW.status))
    EXECUTE FUNCTION amemo_right_guard();
CREATE TRIGGER right_revision_new BEFORE INSERT ON atom_revision FOR EACH ROW
    WHEN (coalesce(current_setting('amemo.writable', true), '') <> '') EXECUTE FUNCTION amemo_right_guard();
CREATE TRIGGER right_revision_reviewed BEFORE UPDATE OF review_state ON atom_revision FOR EACH ROW
    WHEN (coalesce(current_setting('amemo.writable', true), '') <> ''
          AND OLD.review_state IS DISTINCT FROM NEW.review_state) EXECUTE FUNCTION amemo_right_guard();
CREATE TRIGGER right_link_new BEFORE INSERT ON link FOR EACH ROW
    WHEN (coalesce(current_setting('amemo.writable', true), '') <> '') EXECUTE FUNCTION amemo_right_guard();
CREATE TRIGGER right_member_new BEFORE INSERT ON molecule_member FOR EACH ROW
    WHEN (coalesce(current_setting('amemo.writable', true), '') <> '') EXECUTE FUNCTION amemo_right_guard();
