-- When and how much Catalyst works by himself (a20, «Работа в фоне», «Расходы»). This computer only: on a team server
-- the background work is off. The questions under an answer and its length are in catalyst_settings and catalyst_team.

-- run_when: now — after a saved record and once a day; day — in the first quiet minute after 03:00 or after the app
-- opens; week — the same once a week; button — never by himself. Before there was no choice, so everybody gets the new
-- default. week_share: percent of the weekly limit for the passes nobody asked for; NULL — no ceiling. offers:
-- «Предлагать, как тратить меньше». off_by_hand: the person turned the background work off, and an agent connected
-- later does not turn it on. stop_asked: «Пауза» of the running pass, it lives as long as the lease. links_weekly,
-- advice_paused and cards_model (client:exact-model) are set by a «Да» to an offer (amemo/catalyst/offers.py).
ALTER TABLE maintenance_state
    ADD COLUMN run_when text NOT NULL DEFAULT 'day' CHECK (run_when IN ('now', 'day', 'week', 'button')),
    ADD COLUMN week_share smallint DEFAULT 10 CHECK (week_share IN (5, 10, 20, 50)),
    ADD COLUMN offers boolean NOT NULL DEFAULT true,
    ADD COLUMN off_by_hand boolean NOT NULL DEFAULT false,
    ADD COLUMN stop_asked boolean NOT NULL DEFAULT false,
    ADD COLUMN links_weekly boolean NOT NULL DEFAULT false,
    ADD COLUMN advice_paused boolean NOT NULL DEFAULT false,
    ADD COLUMN cards_model text CHECK (cards_model ~ '^[a-z0-9-]+:[A-Za-z0-9][A-Za-z0-9._/:-]*$'),
    DROP CONSTRAINT maintenance_state_last_result_check,
    ADD CONSTRAINT maintenance_state_last_result_check
        CHECK (last_result IN ('done', 'partial', 'failed', 'skipped', 'refused', 'paused', 'lease_held'));

-- Who has an agent or had a pass and stands at «off» keeps «off»: whether it was turned off is not known.
UPDATE maintenance_state
SET off_by_hand = (NOT enabled AND (explicit_agents OR linker IS NOT NULL OR last_run_at IS NOT NULL));

-- Up to where the linker is done with its window: the pages before the one it asked for last (scan.changed). A stopped
-- run moves the checkpoint here.
ALTER TABLE maintenance_run ADD COLUMN scan_done timestamptz;

-- The one message about the new defaults, for whoever has the background work on. «Вернуть» sets the old values: what
-- 0.1.0a19 did. It is shown after the first pass (amemo/catalyst/notices.py).
-- The id carries the present time: db.seed_ids goes on from the latest id of the base, and a random one there would put
-- every later record into a far future, which a server refuses.
INSERT INTO catalyst_notice (id, kind, key, setting, old_value, new_value)
    SELECT uuidv7(), 'defaults', 'defaults', 'maintenance',
           '{"when": "now", "week_share": null}'::jsonb, '{"when": "day", "week_share": 10}'::jsonb
    FROM maintenance_state WHERE enabled AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'team');
