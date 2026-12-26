-- What leaves this computer (plan 2026-12-23-amemo-record-versions, decision 8; review of parts 1 and 4, outgoing-1,
-- -3, -4). Publishing writes no clean local revision: the own row keeps its import path, author, verdicts, exact text,
-- vector and links. Only the body on the wire differs (amemo.outgoing.wire), and atom_revision.origin_hash (0059)
-- keeps the hash of what was sent, as it already does for a body whose ids were translated. So when the server
-- returns the revision, id and hash match and nothing changes here.
--
-- A revision stays immutable. The one new change allowed: origin_hash set to a value, with every other column the
-- same. Each sending writes the hash of its own body: a record published to one cloud crystal, brought home and
-- published to another leaves with another body (review exchange-r4-3). Additive and instant; nothing is backfilled.
CREATE OR REPLACE FUNCTION amemo_revision_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amemo: ревизию нельзя удалить (%)', TG_TABLE_NAME;
    END IF;
    -- the hash of the body that left for the server, written when the body is sent (amemo.sync.push)
    IF TG_TABLE_NAME = 'atom_revision' AND (to_jsonb(NEW)->>'origin_hash') IS NOT NULL
       AND (to_jsonb(NEW) - 'origin_hash') = (to_jsonb(OLD) - 'origin_hash') THEN
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'review_state' - 'reviewed_by' - 'reviewed_at')
       IS DISTINCT FROM (to_jsonb(OLD) - 'review_state' - 'reviewed_by' - 'reviewed_at') THEN
        RAISE EXCEPTION 'amemo: ревизию нельзя изменить — только решение проверки (%)', TG_TABLE_NAME;
    END IF;
    IF OLD.review_state <> 'pending' OR NEW.review_state NOT IN ('accepted', 'declined')
       OR NEW.reviewed_by IS NULL OR NEW.reviewed_at IS NULL THEN
        RAISE EXCEPTION 'amemo: решение проверки — только pending → accepted / declined, с автором и временем';
    END IF;
    RETURN NEW;
END
$$;
