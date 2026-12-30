"""What the work of Catalyst cost in the last seven days and what came of it (GET /catalyst/usage).

The journal (spending, limits) is read, no provider is asked. Only numbers leave it: tokens by day and by purpose, the
windows of the limit with the part that was ours (share), what was accepted, and money for the person's own key.
«At least» (partial) is said wherever a run did not name its tokens.
"""
from __future__ import annotations

import re
from datetime import datetime, time, timedelta

from psycopg.rows import dict_row

from ..maintenance import access
from . import prices, share, spending

DAYS = 7
WEEK = DAYS * 24 * 60                    # minutes; Claude does not name the length of the weekly window of one model
KINDS = ("input", "cache_write", "cache_read", "output")
WINDOWS = ("session", "week", "model", "other")

# What came of the work of these runs: accepted, rejected, not looked at. A record that changed since (stale), a link
# that the review replaced with a better one (countered) and what could not be written (access.PUT_ASIDE) are in none
# of them.
_COUNTED = access.counted_sql("pending_reason")
RESULTS = {
    # «published» is the word of the reviewing agent; the person's own word is the removal of a link (withdrawn)
    "links": "SELECT count(*) FILTER (WHERE state = 'published'), "
             "count(*) FILTER (WHERE state IN ('rejected', 'withdrawn')), count(*) FILTER (WHERE state = 'pending') "
             f"FROM link_proposal WHERE proposer_run_id = ANY(%(passes)s::uuid[]) AND {_COUNTED}",
    "tidying": "SELECT count(*) FILTER (WHERE state = 'applied'), "
               "count(*) FILTER (WHERE state IN ('rejected', 'withdrawn')), count(*) FILTER (WHERE state = 'pending') "
               f"FROM enrich_proposal WHERE proposer_run_id = ANY(%(passes)s::uuid[]) AND {_COUNTED}",
    # what the pass confirmed itself, and what it refuted (its advice to the person is «reject»): followed, not
    # followed, not answered; a decision that was undone stands again as an open item with the same advice. What he said
    # of a pair (maintenance.doubles) is another work
    "records_check": """
        WITH advice AS (
            SELECT DISTINCT ON (v.review_item_id) v.review_item_id, v.recommend FROM catalyst_verdict v
            WHERE v.run_id = ANY(%(passes)s::uuid[]) AND v.kind = 'recommendation' AND v.state = 'published'
              AND NOT EXISTS (SELECT 1 FROM review_batch_item b
                              WHERE b.review_item_id = v.review_item_id AND b.reopened_item IS NOT NULL)
            ORDER BY v.review_item_id, v.created_at DESC),
        told AS (
            SELECT ri.state, h.outcome = CASE a.recommend WHEN 'accept' THEN 'confirmed' ELSE 'refuted' END AS followed
            FROM advice a JOIN review_item ri ON ri.id = a.review_item_id
            LEFT JOIN verification h ON h.review_item_id = a.review_item_id)
        SELECT count(*) FILTER (WHERE followed) + (
                   SELECT count(*) FROM catalyst_verdict v JOIN review_item c ON c.id = v.review_item_id
                   WHERE v.run_id = ANY(%(passes)s::uuid[]) AND v.kind = 'verdict' AND v.state = 'applied'
                   AND v.outcome = 'confirmed' AND c.reason <> 'duplicate'),
               count(*) FILTER (WHERE NOT followed),
               count(*) FILTER (WHERE state = 'queued' OR state = 'claimed')
        FROM told""",
    # a text that nobody took expires in ten minutes: that is «not looked at», not a refusal
    "texts": "SELECT count(*) FILTER (WHERE taken), 0, count(*) FILTER (WHERE NOT taken) FROM ("
             "SELECT bool_or(receipt IS NOT NULL) AS taken FROM catalyst_text_proposal "
             "WHERE job = ANY(%(jobs)s::uuid[]) GROUP BY job) AS offered",
}


def report(conn) -> dict:
    now = datetime.now().astimezone()
    first = now.date() - timedelta(days=DAYS - 1)
    since, runs = begun(conn), kept(conn)
    begin = datetime.combine(first, time()).astimezone()                  # midnight of this computer
    week = [r for r in runs if r["started_at"] >= begin]
    by_day: dict = {first + timedelta(days=n): [] for n in range(DAYS)}
    for r in week:
        by_day.setdefault(r["started_at"].astimezone().date(), []).append(r)
    return {"since": _iso(since), **_total(week), "kinds": {k: sum(r[k] or 0 for r in week) for k in KINDS},
            "days": [{"day": day.isoformat(), **_total(rows), "purposes": _purposes(rows)}
                     for day, rows in sorted(by_day.items())],
            "purposes": _purposes(week), "results": _results(conn, week), "money": _money(week),
            "limits": _limits(conn, runs, since, now)}


def _iso(at: datetime | None) -> str | None:
    return at.isoformat() if at else None


def begun(conn) -> datetime | None:
    """When the statistics began."""
    return conn.execute("SELECT least((SELECT min(started_at) FROM model_run), "
                        "(SELECT min(read_at) FROM limit_reading))").fetchone()[0]


def kept(conn) -> list[dict]:
    """Every run that is kept; without the ones the provider refused, they cost nothing."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            "SELECT started_at, finished_at, purpose, asked, provider, client, model, account, own_key, input, "
            "cache_write, cache_read, output, weight, cost_micros, ref_kind, ref FROM model_run "
            "WHERE reason IS NULL OR reason <> ALL(%s) ORDER BY started_at, id", (list(spending.UNUSED),)).fetchall()
    for r in rows:
        said = [r[k] for k in KINDS if r[k] is not None]
        r["tokens"] = sum(said) if said else None
    return rows


def _total(rows) -> dict:
    return {"tokens": sum(r["tokens"] or 0 for r in rows), "runs": len(rows),
            "partial": any(r["tokens"] is None for r in rows)}


def _purposes(rows) -> list[dict]:
    parts: dict = {}
    for r in rows:
        parts.setdefault(r["purpose"], []).append(r)
    return sorted(({"purpose": name, **_total(mine)} for name, mine in parts.items()),
                  key=lambda p: (-p["tokens"], p["purpose"]))


def _results(conn, week) -> list[dict]:
    refs = {kind: list({r["ref"] for r in week if r["ref_kind"] == ref_kind and r["ref"]})
            for kind, ref_kind in (("passes", "pass"), ("jobs", "job"))}
    out = []
    for work, query in RESULTS.items():
        accepted, rejected, waiting = conn.execute(query, refs).fetchone()
        if accepted or rejected or waiting:
            out.append({"work": work, "accepted": accepted, "rejected": rejected, "waiting": waiting})
    return out


def _money(week) -> dict | None:
    """Only for the person's own key: a subscription has no bill for a run."""
    paid = [r for r in week if r["own_key"]]
    if not paid:
        return None
    return {"micros": sum(r["cost_micros"] or 0 for r in paid), "partial": any(r["cost_micros"] is None for r in paid),
            "prices_of": prices.CHECKED.isoformat()}


def _limits(conn, runs, since, now) -> list[dict]:
    """The windows that still go on, by account, the one read last first."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute("SELECT provider, account, kind, scope, minutes, percent, resets_at, read_at "
                           "FROM limit_reading ORDER BY read_at, id").fetchall()
    accounts: dict = {}
    for r in rows:
        windows = accounts.setdefault((r["provider"], r["account"]), {})
        windows.setdefault((r["kind"], r["scope"], r["minutes"]), []).append(r)
    out = []
    for (provider, account), windows in accounts.items():
        live = [w for w in windows.values() if goes_on(w[-1], now)]
        if not live:
            continue
        # a run whose program did not name its account may have been on this one
        mine = of_account(runs, provider, account)
        live.sort(key=lambda w: (WINDOWS.index(w[-1]["kind"]), w[-1]["scope"] or "", w[-1]["minutes"] or 0))
        out.append({"provider": provider, "read_at": _iso(max(w[-1]["read_at"] for w in live)),
                    "windows": [_window(w, mine, account, since) for w in live]})
    return sorted(out, key=lambda limit: datetime.fromisoformat(limit["read_at"]), reverse=True)


def goes_on(last: dict, now: datetime) -> bool:
    if last["resets_at"] is None:                                          # not used when it was read
        return last["read_at"] > now - timedelta(days=1)
    return last["resets_at"] > now


def of_account(runs, provider, account) -> list[dict]:
    """The runs that may have spent the limit of this account."""
    return [r for r in runs if r["provider"] == provider and not r["own_key"]
            and (r["account"] == account or None in (r["account"], account))]


def length(window) -> int | None:
    """Minutes of a window by its reading."""
    return window["minutes"] or (WEEK if window["kind"] == "model" else None)


def within(scope, model) -> bool:
    """Does a run of this model spend this window? scope — the model of a window that is only for one."""
    if not scope:
        return True
    name = re.sub(r"[^a-z0-9]+", "-", scope.lower()).strip("-")            # «Fable 5» → fable-5
    return bool(name) and name in model.lower()


def read(readings) -> list[share.Reading]:
    return [share.Reading(r["read_at"], r["percent"], r["resets_at"]) for r in readings]


def told(readings, runs, account, since) -> share.Share:
    """The share of these runs in the window of these readings."""
    return share.share(
        read(readings),
        [share.Run(r["started_at"], r["finished_at"], r["weight"] if r["account"] == account else None) for r in runs],
        minutes=length(readings[-1]), since=since)


def _window(readings, runs, account, since) -> dict:
    last = readings[-1]
    minutes = length(last)
    runs = [r for r in runs if within(last["scope"], r["model"])]
    ours = told(readings, runs, account, since)
    begin = last["resets_at"] - timedelta(minutes=minutes) if last["resets_at"] and minutes else None
    spent = _total([r for r in runs if r["finished_at"] > begin]) if begin else None
    return {"kind": last["kind"], "scope": last["scope"], "percent": last["percent"], "minutes": last["minutes"],
            "resets_at": _iso(last["resets_at"]), "read_at": _iso(last["read_at"]),
            "tokens": spent["tokens"] if spent else None,
            # a window older than the journal: what we spent in it before is not known
            "partial": bool(spent and (spent["partial"] or since is None or begin < since)),
            "share": {"level": ours.level, "points": ours.points}}
