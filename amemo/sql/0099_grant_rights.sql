-- Rights of a site or a key, crystal by crystal, as Catalyst and the programs have them (0096). Until now an access
-- had a list of crystals and one word for all of them. The agent of a call is «grant:<id>» here; amemo_right() stays
-- the one place that answers.

-- crystals: what it sees; write_crystals: where it writes too; named_crystals: chosen for this crystal by name, so no
-- choice for a group touches it; own_mode, cloud_mode: the choice for all own and for all cloud crystals. A crystal
-- in none of the lists is closed: so is a new one, until the person gives it.
ALTER TABLE oauth_grant DROP CONSTRAINT oauth_grant_crystals_check;           -- «sees nothing» can be chosen later
ALTER TABLE oauth_grant
    ADD COLUMN write_crystals uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN named_crystals uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN own_mode   text NOT NULL DEFAULT 'read' CHECK (own_mode IN ('deny', 'read', 'service')),
    ADD COLUMN cloud_mode text NOT NULL DEFAULT 'read' CHECK (cloud_mode IN ('deny', 'read', 'service')),
    ADD CONSTRAINT oauth_grant_write CHECK (write_crystals <@ crystals);

-- the same four beside approved_crystals, from «Разрешить» in amemo to the code on the page of the sign-in
ALTER TABLE oauth_request
    ADD COLUMN approved_write uuid[],
    ADD COLUMN approved_named uuid[],
    ADD COLUMN approved_own   text CHECK (approved_own IN ('deny', 'read', 'service')),
    ADD COLUMN approved_cloud text CHECK (approved_cloud IN ('deny', 'read', 'service'));

-- What is given already stays, letter by letter: the list and the word, narrowed as until now by a choice for all
-- programs that names the crystal. The server is asked at every call and is not written down.
UPDATE oauth_grant g SET
    crystals = ARRAY(SELECT x FROM unnest(g.crystals) x WHERE NOT EXISTS (
        SELECT 1 FROM crystal_right r WHERE r.who = '*' AND r.crystal = x AND r.mode = 'deny')),
    write_crystals = CASE WHEN g.scope = 'amemo.read' THEN '{}' ELSE ARRAY(
        SELECT x FROM unnest(g.crystals) x WHERE NOT EXISTS (
            SELECT 1 FROM crystal_right r WHERE r.who = '*' AND r.crystal = x AND r.mode <> 'service')) END;
-- A sign-in allowed before the update, its code typed after it: it gives what it would have given the minute before.
UPDATE oauth_request q SET
    approved_crystals = ARRAY(SELECT x FROM unnest(q.approved_crystals) x WHERE NOT EXISTS (
        SELECT 1 FROM crystal_right r WHERE r.who = '*' AND r.crystal = x AND r.mode = 'deny')),
    approved_write = CASE WHEN q.approved_scope = 'amemo.read' THEN '{}' ELSE ARRAY(
        SELECT x FROM unnest(q.approved_crystals) x WHERE NOT EXISTS (
            SELECT 1 FROM crystal_right r WHERE r.who = '*' AND r.crystal = x AND r.mode <> 'service')) END,
    approved_named = '{}'
WHERE q.decision IS NULL AND q.approved_at IS NOT NULL;
-- The choice for a group is the widest right the access has in it: a crystal that has less stands apart, and nothing
-- given is narrowed by the group. A sort without crystals gets the rule.
WITH had AS (
    SELECT id, crystals, write_crystals FROM oauth_grant
    UNION ALL
    SELECT id, approved_crystals, approved_write FROM oauth_request WHERE approved_write IS NOT NULL),
given AS (
    SELECT h.id, amemo_crystal_sort(c.id) AS sort,
           max(CASE WHEN c.id = ANY (h.write_crystals) THEN 'service' WHEN c.id = ANY (h.crystals) THEN 'read'
                    ELSE 'deny' END COLLATE "C") AS mode
    FROM had h CROSS JOIN crystal c WHERE c.retired_at IS NULL GROUP BY h.id, amemo_crystal_sort(c.id)),
waiting AS (
    UPDATE oauth_request q SET
        approved_own = coalesce((SELECT n.mode FROM given n WHERE n.id = q.id AND n.sort = 'own'),
                                CASE WHEN q.approved_scope = 'amemo.read' THEN 'read' ELSE 'service' END),
        approved_cloud = coalesce((SELECT n.mode FROM given n WHERE n.id = q.id AND n.sort = 'cloud'), 'read')
    WHERE q.approved_write IS NOT NULL)
UPDATE oauth_grant g SET
    own_mode = coalesce((SELECT n.mode FROM given n WHERE n.id = g.id AND n.sort = 'own'),
                        CASE WHEN g.scope = 'amemo.read' THEN 'read' ELSE 'service' END),
    cloud_mode = coalesce((SELECT n.mode FROM given n WHERE n.id = g.id AND n.sort = 'cloud'), 'read');
-- the word of the protocol follows
UPDATE oauth_grant SET scope = 'amemo.read' WHERE write_crystals = '{}';
UPDATE oauth_request SET approved_scope = 'amemo.read' WHERE approved_write = '{}';

-- «grant:<id>»: what was given to the access, and never more than the choice for the sort the crystal has now, unless
-- it was chosen by name: an own crystal that became a cloud one falls to the choice for cloud ones. An access that was
-- taken away has nothing. For everybody else the order of 0096 stays as it was.
CREATE OR REPLACE FUNCTION amemo_right_chosen(whose text, agent text, target uuid) RETURNS text
LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN agent LIKE 'grant:%' THEN coalesce(
        (SELECT CASE WHEN target = ANY (g.named_crystals) THEN given.mode
                     ELSE least(given.mode, CASE s.sort WHEN 'cloud' THEN g.cloud_mode ELSE g.own_mode END
                                            COLLATE "C") END
         FROM oauth_grant g CROSS JOIN LATERAL (
             SELECT CASE WHEN target = ANY (g.write_crystals) THEN 'service' WHEN target = ANY (g.crystals) THEN 'read'
                         ELSE 'deny' END COLLATE "C" AS mode) given
         -- the name of the function: oauth_grant has a column «agent» of its own
         WHERE 'grant:' || g.id::text = amemo_right_chosen.agent AND g.revoked_at IS NULL),
        'deny')
    ELSE coalesce(
        (SELECT r.mode FROM crystal_right r WHERE r.owner = whose AND r.who = agent AND r.crystal = target),
        (SELECT r.mode FROM crystal_right r WHERE r.owner = whose AND r.who = '*' AND agent <> 'catalyst'
            AND r.crystal = target),
        (SELECT r.mode FROM crystal_right r WHERE r.owner = whose AND r.who = agent AND agent <> '*'
            AND r.sort = s.sort),
        (SELECT 'service' FROM project_trust t WHERE agent <> 'catalyst' AND t.crystal = target
            AND t.state = 'trusted' LIMIT 1),
        (SELECT r.mode FROM crystal_right r WHERE r.owner = whose AND r.who = '*' AND agent <> 'catalyst'
            AND r.sort = s.sort),
        CASE s.sort WHEN 'cloud' THEN 'read' ELSE 'service' END) END
    FROM (SELECT amemo_crystal_sort(target) AS sort) s
$$;
