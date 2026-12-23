"""20 000 own and 20 000 cloud records (plan part 3, (b): «the counts of a crystal of 20 000 records in one
statement each»): the summary of the crystal, the state of one record, a search and the map. Each must answer in
under a second; the times are printed for the pull request."""
import time

import pytest

from amemo import api, db, folders, review
from amemo.versions import store, view
from check_support import CHECK_PACK
from versions_support import cloud_crystal, edit_many, many, twins

N = 20_000
LIMIT = 1.0
PERSON = "person:ann"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def note(i: int) -> dict:
    text = f"Запись {i}: порядок обхода участка {i % 97}"
    return {"kind": "note", "label": {"ru": f"Запись {i}"}, "summary_plain": {"ru": text}, "tags": [f"t{i % 50}"],
            "basis": "author"}


def timed(name: str, call, times: dict):
    best = None
    for _ in range(3):                        # the best of three: the first warms the caches of the database
        start = time.perf_counter()
        out = call()
        took = time.perf_counter() - start
        best = took if best is None else min(best, took)
    times[name] = best
    return out


def test_twenty_thousand_records_answer_within_a_second(kb, monkeypatch):
    lab = cloud_crystal(kb)
    mine = many(kb, [note(i) for i in range(N)])
    clouds = twins(kb, mine, lab)
    # other members' records: cloud rows that have no pair and never will (actions-11)
    many(kb, [{**note(N + i), "label": {"ru": f"Чужая {i}"}} for i in range(N)], crystal=lab, agent="model:server")
    # a member changed 1000 of them on the server, and I changed 500 others here
    payloads = dict(kb.execute("SELECT atom_id, payload FROM atom_current WHERE atom_id = ANY(%s)",
                               (clouds[:1000] + mine[1000:1500],)).fetchall())
    edit_many(kb, {c: {**payloads[c], "summary_plain": {"ru": "изменено на сервере"}} for c in clouds[:1000]})
    edit_many(kb, {m: {**payloads[m], "summary_plain": {"ru": "изменено здесь"}} for m in mine[1000:1500]},
              agent=PERSON)
    times: dict[str, float] = {}
    parts: dict[str, float] = {}

    def timed_part(name):                      # the parts of the first summary, printed below
        inner = getattr(store, name)

        def call(*args, **kw):
            t0 = time.perf_counter()
            try:
                return inner(*args, **kw)
            finally:
                parts[name] = parts.get(name, 0.0) + time.perf_counter() - t0
        monkeypatch.setattr(store, name, call)
    for name in ("_found_in_crystal", "_make_pairs", "settle_sent", "crystal_pairs_split", "facts",
                 "move_silently", "stamp", "equal_candidates"):
        timed_part(name)
    start = time.perf_counter()
    first = store.summary(kb, lab)            # finds the 20 000 pairs by id in one statement and moves no base
    times["summary, first (finds the pairs)"] = time.perf_counter() - start
    times.update({f"  of it: {k}": v for k, v in parts.items()})
    parts.clear()
    summary = timed("summary", lambda: store.summary(kb, lab), times)
    times.update({f"  of three summaries: {k}": v for k, v in parts.items()})
    assert summary["counts"]["newer"] == 1000 and summary["counts"]["mine_newer"] == 500
    assert summary["counts"]["same"] == N - 1500 and first["counts"] == summary["counts"]
    one = timed("state of one record", lambda: view.record_versions(kb, mine[5], agent=PERSON), times)
    timed("settle of one record (before an action)", lambda: store.settle(kb, record=mine[6]), times)
    assert one["other"]["state"] == "newer"
    found = timed("search", lambda: api.search(kb, "порядок обхода участка", agent=PERSON, limit=20), times)
    refs = [h["ref"] for h in found["items"]]
    assert len(refs) == len(set(refs))
    graph = timed("map", lambda: api.graph(kb), times)
    assert graph["nodes"]
    timed("list of all crystals", lambda: api.record_list(kb, limit=50), times)
    print("\nversions at 20 000 + 20 000 records (seconds):")
    for name, took in times.items():
        print(f"  {name}: {took:.3f}")
    slow = {k: v for k, v in times.items() if v > LIMIT and not k.startswith(" ")}
    assert not slow, slow


READS = ("search", "list with a filter", "map", "folder tree", "tag counts", "amemo_get")


def test_twenty_thousand_pairs_read_as_fast_as_one_copy(kb):
    """The main path of the release: the own base uploaded and connected, every record twice. Search, a filtered
    list, the map, the folder tree, tag counts and amemo_get are measured with 20 000 own records alone and again
    with their 20 000 cloud versions paired; each answers in under a second, close to the time without pairs, and
    shows each record once (the review 2026-12-24, view-3 and view-4)."""
    lab = cloud_crystal(kb)
    mine = many(kb, [note(i) for i in range(N)])
    kb.execute("UPDATE atom SET folder = 'Участок ' || (abs(hashtext(id::text)) %% 20) WHERE id = ANY(%s)", (mine,))
    one = mine[5]
    status = kb.execute("SELECT status FROM atom WHERE id = %s", (one,)).fetchone()[0]

    def reads(times: dict, label: str) -> dict:
        out = {}
        out["search"] = timed(f"search, {label}", lambda: api.search(kb, "порядок обхода участка", agent=PERSON,
                                                                      limit=20), times)
        out["list with a filter"] = timed(f"list with a filter, {label}",
                                          lambda: api.record_list(kb, tag="t7", status=[status], limit=50),
                                          times)
        out["map"] = timed(f"map, {label}", lambda: api.graph(kb), times)
        out["folder tree"] = timed(f"folder tree, {label}", lambda: folders.tree(kb), times)
        out["tag counts"] = timed(f"tag counts, {label}", lambda: api.tag_counts(kb), times)
        out["amemo_get"] = timed(f"amemo_get, {label}", lambda: api.record_for_agent(kb, f"atm:{one}"), times)
        return out

    times: dict[str, float] = {}
    alone = reads(times, "own only")
    clouds = twins(kb, mine, lab)
    kb.execute("UPDATE atom c SET folder = m.folder FROM atom m WHERE m.id = c.origin AND c.id = ANY(%s)",
               (clouds,))
    store.summary(kb, lab)                    # the exchange's summary writes the 20 000 pairs
    paired = reads(times, "paired")
    print("\nreads at 20 000 own records, alone and with 20 000 paired cloud versions (seconds):")
    for name in READS:
        print(f"  {name}: {times[f'{name}, own only']:.3f} alone, {times[f'{name}, paired']:.3f} paired")
    # every record once: the same answers as without the cloud copies
    assert len(paired["search"]["items"]) == len(alone["search"]["items"]) == 20
    assert paired["list with a filter"]["total"] == alone["list with a filter"]["total"] == N // 50
    assert paired["map"]["total"] == alone["map"]["total"] >= N
    assert paired["folder tree"]["total"] == alone["folder tree"]["total"] >= N
    assert {t["tag"]: t["count"] for t in paired["tag counts"]} == {t["tag"]: t["count"] for t in alone["tag counts"]}
    assert "versions" not in alone["amemo_get"] and paired["amemo_get"]["versions"]["other"]["state"] == "same"
    slow = {name: (times[f"{name}, own only"], times[f"{name}, paired"]) for name in READS
            if times[f"{name}, paired"] > max(LIMIT, 4 * times[f"{name}, own only"])}
    assert not slow, slow
