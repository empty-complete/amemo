"""What Catalyst's work cost and what came of it (GET and DELETE /catalyst/usage): the numbers of the report, who may
read it, and that nothing but numbers leaves the journal."""
from datetime import datetime, timedelta

import contract
from amemo import records, review, review_batch, team
from amemo.catalyst import limits, prices, spending
from amemo.catalyst.spending_report import report
from amemo.ids import uuid7
from test_review_batch import PERSON, item, kb, pairs, recommend, run  # noqa: F401 — kb and run are fixtures

URL = "/catalyst/usage"
SAME = {"Sec-Fetch-Site": "same-origin"}
MINE, OTHER = "a" * 64, "b" * 64
SILENT = dict.fromkeys(("input", "cache_write", "cache_read", "output", "weight"))


def insert(conn, table, row):
    conn.execute(f"INSERT INTO {table} ({', '.join(row)}) VALUES ({', '.join(['%s'] * len(row))})", list(row.values()))


def add(conn, hours, **fields):
    """A run of 460 tokens that ended so many hours ago."""
    end = spending.now() - timedelta(hours=hours)
    insert(conn, "model_run", {
        "id": uuid7(), "started_at": end - timedelta(seconds=1), "finished_at": end, "purpose": "links",
        "asked": False, "provider": "claude", "client": "claude-code", "model": "claude-opus-5-5", "account": MINE,
        "input": 100, "cache_write": 20, "cache_read": 300, "output": 40, "weight": 1420, "state": "done"} | fields)


def read(conn, hours, percent, *, left=100, **fields):
    """A reading of the limit so many hours ago; left — hours until the window ends."""
    now = spending.now()
    insert(conn, "limit_reading", {
        "id": uuid7(), "provider": "claude", "account": MINE, "kind": "week", "minutes": 10080, "percent": percent,
        "resets_at": now + timedelta(hours=left), "read_at": now - timedelta(hours=hours)} | fields)


def poll(conn, hours, **windows):
    """The status bar read the limit so many hours ago; windows — kind=(percent, hours from now to the reset)."""
    now = spending.now()
    minutes = {"session": 300, "week": 10080}
    limits.store(conn, [{"provider": "claude", "state": "ok", "read_at": (now - timedelta(hours=hours)).isoformat(),
                         "windows": [{"kind": kind, "scope": None, "minutes": minutes.get(kind), "percent": percent,
                                      "resets_at": left and (now + timedelta(hours=left)).isoformat()}
                                     for kind, (percent, left) in windows.items()]}])


def test_the_week_adds_up_by_day_and_by_purpose(kb):  # noqa: F811
    assert report(kb)["since"] is None
    add(kb, 0)
    add(kb, 0, purpose="answer", state="failed", reason="timeout", **SILENT)
    add(kb, 24, purpose="answer", output=0)
    add(kb, 24, state="failed", reason="usage_limit", **SILENT)          # refused by the provider: not a run
    add(kb, 7 * 24 + 1)                                                  # before these seven days
    out = report(kb)
    contract.component("CatalystUsage", out)
    assert (out["tokens"], out["runs"], out["partial"]) == (880, 3, True)
    assert out["kinds"] == {"input": 200, "cache_write": 40, "cache_read": 600, "output": 40}
    assert [(d["tokens"], d["runs"], d["partial"]) for d in out["days"]] == [
        *[(0, 0, False)] * 5, (420, 1, False), (460, 2, True)]
    assert out["days"][-1]["day"] == datetime.now().date().isoformat()
    assert out["purposes"] == [{"purpose": "links", "tokens": 460, "runs": 1, "partial": False},
                               {"purpose": "answer", "tokens": 420, "runs": 2, "partial": True}]
    assert out["money"] is None                                          # a subscription has no bill for a run
    add(kb, 0, client="claude-api", own_key=True, cost_micros=1420)
    add(kb, 0, client="codex-api", provider="openai", own_key=True)      # a model without a list price
    assert report(kb)["money"] == {"micros": 1420, "partial": True, "prices_of": prices.CHECKED.isoformat()}


def test_what_came_of_the_work_and_what_nobody_looked_at(kb, store, docs, run):  # noqa: F811
    (a, ra), (b, rb), (c, rc), (d, rd) = made = [item(kb, store, docs, n) for n in range(1, 5)]
    for item_id, rec in made:
        recommend(kb, run, item_id, rec)
    ends = [f"atm:{rec['record_id']}" for rec in (ra, rc)]
    records.commit(kb, [], [{"rel": "refines", "src": ends[0], "dst": ends[1]}], agent=PERSON)
    link = kb.execute("SELECT id FROM link WHERE rel = 'refines' AND src_atom = %s", (ra["record_id"],)).fetchone()[0]
    for rel, state, reason in (("refines", "published", None), ("answers", "rejected", None),
                               ("example_of", "withdrawn", "owner_withdrawn"), ("depends_on", "pending", None),
                               ("see_also", "withdrawn", "cloud_record")):      # not made: nobody rejected it
        insert(kb, "link_proposal", {
            "id": uuid7(), "rel": rel, "src_atom": ra["record_id"], "src_revision": 1, "src_quote": "q",
            "src_start": 0, "src_end": 1, "dst_atom": rc["record_id"], "dst_revision": 1, "dst_quote": "q",
            "dst_start": 0, "dst_end": 1, "reason": "same load", "rules_version": "linking/1", "origin": "linker",
            "proposer_run_id": run, "proposer_model_source": "observed", "state": state,
            "link_id": link if state == "published" else None, "pending_reason": reason,
            "decided_at": None if state == "pending" else spending.now()})
    assert report(kb)["results"] == []                                   # the journal does not know this pass
    add(kb, 0, ref_kind="pass", ref=run)
    review_batch.apply(kb, pairs(kb, a), agent=PERSON)
    review.resolve(kb, b, "refuted", agent=PERSON)                       # against the advice
    again = review_batch.apply(kb, pairs(kb, d), agent=PERSON)
    review_batch.undo(kb, again["batch"], agent=PERSON)                  # waits again, once
    for n, reason in ((5, "audit"), (6, review.DOUBLE)):                 # a pair is not a record he confirmed
        judged, rec = item(kb, store, docs, n, reason=reason)
        insert(kb, "catalyst_verdict", {
            "id": uuid7(), "run_id": run, "review_item_id": judged, "revision_id": rec["revision_id"],
            "kind": "verdict", "outcome": "confirmed", "confidence": 0.9, "reason": "As the source says.",
            "state": "applied"})
    assert report(kb)["results"] == [{"work": "links", "accepted": 1, "rejected": 2, "waiting": 1},
                                     {"work": "records_check", "accepted": 2, "rejected": 1, "waiting": 2}]


def test_a_window_is_told_with_the_runs_of_its_own_account_and_model(kb):  # noqa: F811
    add(kb, 100)                                                         # the journal is older than the window
    add(kb, 9)
    add(kb, 9, model="claude-fable-5")
    add(kb, 9, account=OTHER)
    add(kb, 9, client="claude-api", own_key=True, cost_micros=1420)
    for hours, percent in ((10, 20), (8, 22)):
        read(kb, hours, percent)
        read(kb, hours, 5, kind="model", scope="Fable 5", minutes=None)
    read(kb, 8, 90, kind="session", minutes=300, left=-1)                # over
    read(kb, 7, 44, provider="openai", account=None, left=1)
    codex, claude = report(kb)["limits"]
    assert codex["provider"] == "openai" and codex["windows"][0]["share"] == {"level": "tokens", "points": None}
    assert codex["windows"][0]["partial"] is True                        # it began before the journal
    told = [(w["kind"], w["scope"], w["percent"], w["tokens"], w["partial"], w["share"]) for w in claude["windows"]]
    assert told == [
        ("week", None, 22, 920, False, {"level": "bound", "points": 3}),
        ("model", "Fable 5", 5, 460, False, {"level": "bound", "points": 1})]


def test_a_window_that_stays_level_is_told_by_its_last_reading(kb, monkeypatch):  # noqa: F811
    monkeypatch.setattr(spending, "account", lambda *_: MINE)
    add(kb, 100)                                                         # the journal is older than the week
    add(kb, 1)
    # nobody uses the session, its reset moves on; the week stands; «other» names no reset
    for hours in (30, 2, 0):
        poll(kb, hours, session=(0, 5 - hours), week=(20, 100), other=(44, None))
    assert kb.execute("SELECT count(*) FROM limit_reading").fetchone() == (6,)       # two for each window
    limit, = report(kb)["limits"]
    assert [(w["kind"], w["percent"], w["share"]) for w in limit["windows"]] == [
        ("session", 0, {"level": "tokens", "points": None}),
        ("week", 20, {"level": "bound", "points": 1}),                   # the run lies between two readings
        ("other", 44, {"level": "tokens", "points": None})]
    assert {w["read_at"] for w in limit["windows"]} == {limit["read_at"]}
    assert spending.now() - datetime.fromisoformat(limit["read_at"]) < timedelta(hours=1)


def test_only_the_person_on_this_computer_reads_and_erases(serve, pg):
    client = serve()
    for call, method in ((client.get, "get"), (client.delete, "delete")):
        denied = call(f"/api/v1{URL}", headers=SAME)
        assert denied.status_code == 403 and contract.check(denied, URL, method)["code"] == "person_required"
    client.get("/api/v1/session", headers=SAME)
    add(pg, 1)
    read(pg, 1, 7)
    insert(pg, "catalyst_notice", {"id": uuid7(), "kind": "offer", "key": "links"})
    got = client.get(f"/api/v1{URL}", headers=SAME)
    out = contract.check(got, URL)
    assert got.headers["cache-control"] == "no-store"
    assert (out["tokens"], out["limits"][0]["windows"][0]["percent"]) == (460, 7)
    assert MINE not in got.text and "opus" not in got.text
    denied = client.delete(f"/api/v1{URL}", headers={**SAME, "X-Amemo-Agent": "model:claude-code"})
    assert denied.status_code == 403 and report(pg)["runs"] == 1
    empty = contract.check(client.delete(f"/api/v1{URL}", headers=SAME), URL, "delete")
    assert (empty["since"], empty["tokens"], empty["limits"]) == (None, 0, [])
    assert pg.execute("SELECT count(*) FROM catalyst_notice").fetchone() == (1,)     # the person's answers stay
    team.init(pg)
    assert client.get(f"/api/v1{URL}", headers=SAME).json()["code"] == "scope_unavailable"
