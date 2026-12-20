-- Local authorization settings. The owner row also serializes concurrent policy edits.
CREATE TABLE catalyst_policy_epoch (
    owner text PRIMARY KEY CHECK (owner ~ '^person:[a-z0-9_.-]+$'),
    epoch bigint NOT NULL DEFAULT 0 CHECK (epoch >= 0),
    priority_edits bigint NOT NULL DEFAULT 0 CHECK (priority_edits >= 0)
);

CREATE TABLE catalyst_policy (
    owner text NOT NULL REFERENCES catalyst_policy_epoch(owner),
    crystal uuid NOT NULL REFERENCES crystal(id),
    mode text NOT NULL CHECK (mode IN ('deny', 'read', 'service')),
    priority text NOT NULL DEFAULT 'auto' CHECK (priority IN ('auto', 'low', 'normal', 'high')),
    PRIMARY KEY (owner, crystal)
);

-- Durable authority of a maintenance run. Only the runner writes the initial binding.
CREATE TABLE catalyst_run_scope (
    run_id uuid PRIMARY KEY REFERENCES maintenance_run(id) ON DELETE CASCADE,
    owner text NOT NULL REFERENCES catalyst_policy_epoch(owner),
    epoch bigint NOT NULL CHECK (epoch >= 0),
    crystals uuid[] NOT NULL,
    atoms uuid[]
);

CREATE FUNCTION amemo_catalyst_server_mode(r remote) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN (r).id IS NULL THEN 'service'
        WHEN (r).state IN ('unauthorized','removed') OR (r).sync_state IN ('revoked','detached','other_server')
            OR (r).role IS NULL THEN 'deny'
        WHEN (r).role = 'reader' THEN 'read'
        ELSE 'service' END
$$;

-- An effective change of server authority also invalidates previously delegated work and history.
CREATE FUNCTION amemo_catalyst_remote_epoch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'UPDATE' OR OLD.crystal IS DISTINCT FROM NEW.crystal
        OR amemo_catalyst_server_mode(OLD) <> amemo_catalyst_server_mode(NEW) THEN
        UPDATE catalyst_policy_epoch SET epoch=epoch+1;
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER catalyst_remote_epoch AFTER INSERT OR DELETE OR UPDATE OF crystal, state, role, sync_state
    ON remote FOR EACH ROW EXECUTE FUNCTION amemo_catalyst_remote_epoch();

-- Memory migration 0046 supplies the rows, in either installation order.
DO $$
BEGIN
    IF to_regclass('catalyst_agent_excluded') IS NULL THEN
        CREATE VIEW catalyst_agent_excluded AS SELECT NULL::uuid AS atom WHERE false;
    END IF;
END $$;

-- Old exchanges belong to epoch zero. A policy edit hides the whole unprovable exchange.
ALTER TABLE agent_chat_turn
    ADD COLUMN policy_epoch bigint NOT NULL DEFAULT 0 CHECK (policy_epoch >= 0),
    ADD COLUMN policy_crystals uuid[];

-- JSON serialization writes whitespace inside strings as escape sequences.
CREATE FUNCTION amemo_catalyst_public(payload jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
    SELECT coalesce(payload #>> '{scope,visibility}', '') <> 'private'
        AND payload::text !~* $tag$<([[:space:]]|\\[nrt])*/?([[:space:]]|\\[nrt])*private([[:space:]]|\\[nrt])*>$tag$
$$;

CREATE FUNCTION amemo_catalyst_revoke_derived() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE catalyst_policy_epoch SET epoch=epoch+1;
    RETURN NULL;
END $$;
CREATE TRIGGER catalyst_atom_moved AFTER UPDATE OF crystal ON atom FOR EACH ROW
    WHEN (OLD.crystal IS DISTINCT FROM NEW.crystal) EXECUTE FUNCTION amemo_catalyst_revoke_derived();
CREATE TRIGGER catalyst_revision_private AFTER INSERT ON atom_revision FOR EACH ROW
    WHEN (NOT amemo_catalyst_public(NEW.payload)) EXECUTE FUNCTION amemo_catalyst_revoke_derived();
CREATE TRIGGER catalyst_private_review AFTER UPDATE OF review_state ON atom_revision FOR EACH ROW
    WHEN (OLD.review_state IS DISTINCT FROM NEW.review_state AND NOT amemo_catalyst_public(NEW.payload))
    EXECUTE FUNCTION amemo_catalyst_revoke_derived();
