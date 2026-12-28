"""The offers of Catalyst to spend less («Предлагать, как тратить меньше»): fixed rules over the statistics of seven
days, no model and no training. One is open at a time, a new one comes at most once a week.

No offer spends a key of the person instead of a subscription, raises a limit or touches an answer somebody waits for:
an offer only makes the background work rarer or smaller, gives the cards to a cheaper model of the same connection,
or takes back what earlier offers did. There is no offer about his advice any more: he gives none, a refutation is a
question of its own (review.lane_sql); the column maintenance_state.advice_paused of 0092 is left unused.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta

from psycopg.types.json import Jsonb

from ..ids import uuid7
from ..maintenance import attest, runs
from . import ceiling, notices, prices, share, spending, spending_report

EVERY = timedelta(days=7)                # between two offers, and the days of statistics a rule needs
RESULTS = 20                             # results that were looked at before a rule says anything
DEAR = 10                                # percent of the tokens of Catalyst: below that there is nothing to save
CLEAN = 95                               # percent of the checks that found no fault
BUDGET = 30                              # records per pass then
RARER = {"now": "day", "day": "week"}
WEEKS, WITHIN = 3, timedelta(days=22)    # weeks of the limit in a row
SPARE = 50                               # percent that were used at most: there is plenty left
REST = timedelta(days=21)                # an agreement stands so long before it is offered to take it back


@dataclass(frozen=True)
class Facts:
    """Numbers of the last seven days; links and checks — (kept or clean, of how many)."""
    tokens: dict = field(default_factory=dict)          # by purpose
    links: tuple[int, int] = (0, 0)
    checks: tuple[int, int] = (0, 0)
    weeks: tuple[int, ...] = ()                         # the most that was used in each of the last WEEKS weeks
    agreed: tuple[dict, ...] = ()                       # notices in force for REST or longer


@dataclass(frozen=True)
class Offer:
    kind: str
    old: dict
    new: dict
    data: dict = field(default_factory=dict)            # the numbers of its sentence


def offers(st: dict, facts: Facts) -> list[Offer]:
    """Every rule that holds, the first one is to be told. st — runs.state."""
    total = sum(facts.tokens.values())

    def part(*purposes) -> int:
        return round(100 * sum(facts.tokens.get(p, 0) for p in purposes) / total) if total else 0

    out = []
    kept, of = facts.links
    if not st["links_weekly"] and of >= RESULTS and kept * 10 <= of and part("links", "links_review") >= DEAR:
        out.append(Offer("links", {"links_weekly": False}, {"links_weekly": True},
                         {"percent": part("links", "links_review"), "kept": kept, "of": of}))
    clean, of = facts.checks
    if (st["verify_budget"] > BUDGET and of >= RESULTS and clean * 100 >= of * CLEAN
            and part("records_check") >= DEAR):
        out.append(Offer("clean", {"verify_budget": st["verify_budget"]}, {"verify_budget": BUDGET},
                         {"clean": clean, "of": of}))
    cheaper = _cheaper(st["linker"])
    if cheaper and st["cards_model"] is None and part("card") >= DEAR:
        out.append(Offer("cards", {"cards_model": None}, {"cards_model": cheaper}))
    whole = len(facts.weeks) == WEEKS
    if whole and min(facts.weeks) >= 100 and st["run_when"] in RARER:
        out.append(Offer("limit", {"when": st["run_when"]}, {"when": RARER[st["run_when"]]}))
    if whole and max(facts.weeks) <= SPARE and facts.agreed:
        out.append(Offer(notices.PLENTY, {k: v for n in facts.agreed for k, v in n["new_value"].items()},
                         {k: v for n in facts.agreed for k, v in n["old_value"].items()}))
    return out


def _cheaper(linker: str | None) -> str | None:
    """The Sonnet beside the Opus that fills the cards, of the same program: a sign-in stays a sign-in."""
    client, _, model = (linker or "").partition(":")
    other = attest.family(model).replace("-opus-", "-sonnet-")
    return f"{client}:{other}" if "-opus-" in model and other in prices.LIST else None


def look(conn) -> None:
    """Find what to offer, if it is time for an offer (service.capture_work: once a day and after a pass)."""
    now, st = spending.now(), runs.state(conn)
    waiting = notices.open_offers(conn)
    for n in waiting:                                   # the person changed that setting by hand: the rule is silent
        if not notices.holds(st, n["old_value"]):
            conn.execute("UPDATE catalyst_notice SET answer = 'later', answered_at = now(), "
                         "quiet_until = now() + %s WHERE id = %s", (notices.SILENT, n["id"]))
    began = spending_report.begun(conn)
    if waiting or not st["offers"] or began is None or now - began < EVERY or conn.execute(
            "SELECT 1 FROM catalyst_notice WHERE created_at > %s OR answered_at IS NULL LIMIT 1",
            (now - EVERY,)).fetchone():
        return
    silent = {r[0] for r in conn.execute("SELECT key FROM catalyst_notice WHERE quiet_until > now()")}
    offer = next((o for o in offers(st, _facts(conn, st, now)) if o.kind not in silent), None)
    if offer:
        conn.execute("INSERT INTO catalyst_notice (id, kind, key, data, setting, old_value, new_value) "
                     "VALUES (%s, %s, %s, %s, 'maintenance', %s, %s)",
                     (uuid7(), offer.kind, offer.kind, Jsonb(offer.data), Jsonb(offer.old), Jsonb(offer.new)))


def _facts(conn, st: dict, now: datetime) -> Facts:
    told = spending_report.report(conn)
    kept, dropped = next(((r["accepted"], r["rejected"]) for r in told["results"] if r["work"] == "links"), (0, 0))
    # records compared with their sources; what he said of a pair (maintenance.doubles) is another work
    checks = conn.execute("SELECT count(*) FILTER (WHERE v.outcome = 'confirmed'), count(*) FROM catalyst_verdict v "
                          "JOIN review_item ri ON ri.id = v.review_item_id AND ri.reason <> 'duplicate' "
                          "WHERE v.kind = 'verdict' AND v.state = 'applied' AND v.created_at > now() - %s",
                          (EVERY,)).fetchone()
    return Facts(tokens={p["purpose"]: p["tokens"] for p in told["purposes"]}, links=(kept, kept + dropped),
                 checks=checks, weeks=_weeks(conn, st, now),
                 agreed=tuple(n for n in notices.agreed(conn, st) if n["answered_at"] <= now - REST))


def _weeks(conn, st: dict, now: datetime) -> tuple[int, ...]:
    """The last WEEKS ended weeks of the account Catalyst works on, if they followed each other."""
    provider = ceiling.signed_in(conn, (st["linker"] or "").partition(":")[0])
    if provider is None:                                # an own key: what a sign-in has left is no reason to spend it
        return ()
    _, windows = ceiling.weeks(conn, provider)
    week = next((w for w in windows if w[-1]["kind"] == "week" and w[-1]["scope"] is None), None)
    if week is None:
        return ()
    ended = share.over(spending_report.read(week), minutes=spending_report.length(week[-1]) or spending_report.WEEK,
                       now=now)[-WEEKS:]
    whole = len(ended) == WEEKS and ended[0][0] > now - WITHIN
    return tuple(percent for _, percent in ended) if whole else ()
