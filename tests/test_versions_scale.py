"""20 000 own and 20 000 cloud records (plan part 3, (b): «the counts of a crystal of 20 000 records in one
statement each»): the summary of the crystal, the state of one record, a search and the map. Each must answer in
about a second; the times are printed for the pull request."""
import time

import pytest

from amemo import api, db, folders, records, review
from amemo.versions import store, view
from check_support import CHECK_PACK
from sync_support import doc
from versions_support import cloud_crystal, edit_many, many, twins

pytest_plugins = ["test_team_service", "sync_support"]       # the server and two members (two)

N = 20_000
LINKS = 5_000
EQUAL = 5_000                                  # the old match took about 9 s a round here
# one second, and room for a slow runner: the folder tree, whose code did not change, took 0.79 s on one runner of
# GitHub and 1.01 s on another (2026-12-27); the summary took 1.06 s on the slow one
LIMIT = 1.3
# the first summary after 20 000 new pairs happens once, after an import or a first connection: its own limit
# (2.53 s on the slow runner)
FIRST_LIMIT = 3.0
FIRST = "summary, first (finds the pairs)"
PERSON = "person:ann"


@pytest.fixture
def scale_kb(pg, monkeypatch):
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


@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
def test_twenty_thousand_records_answer_within_a_second(scale_kb, monkeypatch):
    kb = scale_kb
    lab = cloud_crystal(kb)
    mine = many(kb, [note(i) for i in range(N)])
    clouds = twins(kb, mine, lab)
    # other members' records: cloud rows that have no pair and never will (actions-11)
    many(kb, [{**note(N + i), "label": {"ru": f"Чужая {i}"}} for i in range(N)], crystal=lab, agent="model:server")
    # the same folder imported here and on the server under another vault name: equal records written apart, no
    # pairs (view-r4-equal-square: the row «equal» once grew with the square of their number)
    equal = [{"kind": "note", "label": {"ru": f"Равная {i}"}, "summary_plain": {"ru": f"Записано отдельно {i}"},
              "basis": "author"} for i in range(EQUAL)]
    many(kb, equal)
    many(kb, equal, crystal=lab, agent="model:server")
    # a member changed 1000 of them on the server, and I changed 500 others here
    payloads = dict(kb.execute("SELECT atom_id, payload FROM atom_current WHERE atom_id = ANY(%s)",
                               (clouds[:1000] + mine[1000:1500],)).fetchall())
    edit_many(kb, {c: {**payloads[c], "summary_plain": {"ru": "изменено на сервере"}} for c in clouds[:1000]})
    edit_many(kb, {m: {**payloads[m], "summary_plain": {"ru": "изменено здесь"}} for m in mine[1000:1500]},
              agent=PERSON)
    # links and folders, as a real base has them (view-r5-full-map-not-measured): a chain of links among the own
    # records and the same links among their cloud versions, and every record in one of 20 folders
    for at in range(0, LINKS, 500):
        records.commit(kb, [], [{"rel": "see_also", "src": f"atm:{mine[i]}", "dst": f"atm:{mine[i + 1]}"}
                                for i in range(at, min(at + 500, LINKS))], agent=PERSON)
        records.commit(kb, [], [{"rel": "see_also", "src": f"atm:{clouds[i]}", "dst": f"atm:{clouds[i + 1]}"}
                                for i in range(at, min(at + 500, LINKS))], agent="model:server")
    kb.execute("UPDATE atom SET folder = 'Папка ' || (abs(hashtext(id::text)) %% 20) WHERE id = ANY(%s)",
               (mine + clouds,))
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
    for name in ("_pairs_by_id", "_found_in_crystal", "_make_pairs", "_analyze_pairs", "settle_sent",
                 "crystal_pairs_split", "facts", "move_silently", "stamp", "equal_candidates"):
        timed_part(name)
    start = time.perf_counter()
    first = store.summary(kb, lab)            # finds the 20 000 pairs by id in one statement and moves no base
    times[FIRST] = time.perf_counter() - start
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
    # the places that fold the versions of the whole base (round 4: lists, search, maps)
    row = timed(f"row «equal» ({EQUAL} equal records written apart)", lambda: view.row_keys(kb, lab, "equal"), times)
    assert len(row) == EQUAL
    timed("folder tree", lambda: folders.tree(kb), times)
    found = timed("suggestions while typing", lambda: api.suggest(kb, q="Запись 1"), times)
    assert len({s["ref"] for s in found}) == len(found)
    # the newest matches of «Запись 2» are cloud rows edited on the server (clouds[:1000]) whose own versions pass
    # too, so the second read of suggestions runs (r5-suggest-second-read-rebuilds-current-view)
    found = timed("suggestions whose newest matches are cloud rows", lambda: api.suggest(kb, q="Запись 2"), times)
    own = {f"atm:{m}" for m in mine}
    assert found and all(s["ref"] in own for s in found)
    # slow before round 4 already, at the same size (probe of f5fd0a81: 1.5 s and 239 s): printed, not bounded here;
    # the fold of versions adds no pass over the base to them
    for name, call in (("role summary", lambda: api.graph_roles(kb, owner=PERSON)),
                       ("thoughts of the capture field", lambda: api.thought_suggestions(kb, "порядок обхода"))):
        start = time.perf_counter()                  # once: the thoughts take minutes at this size
        call()
        times[f"  known before round 4: {name}"] = time.perf_counter() - start
    timed("map around one record", lambda: api.graph(kb, ref=f"atm:{mine[7]}"), times)
    # the home map asks for every node: printed once, compared with the base in the pull request
    start = time.perf_counter()
    full = api.graph(kb, limit="all")
    times["  full map (limit all, with links and folders)"] = time.perf_counter() - start
    assert full["edges"] and not full["truncated"]
    print("\nversions at 20 000 + 20 000 records (seconds):")
    for name, took in times.items():
        print(f"  {name}: {took:.3f}")
    slow = {k: v for k, v in times.items() if v > (FIRST_LIMIT if k == FIRST else LIMIT) and not k.startswith(" ")}
    assert not slow, slow


FIRST_READ = 2_000
PER_RECORD = 0.030                            # s; main 4b915f6d reads 20 000 records at 6.8 ms each on a runner


@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
@pytest.mark.parametrize("own", [False, True], ids=["into an empty base", "beside the same own records"])
def test_the_first_read_of_a_cloud_crystal_takes_a_bounded_time_per_record(two, own):
    """The first exchange of 2 000 server records, into an empty base and into a base that holds the same records
    as own ones (each becomes a pair): the time per record is printed and bounded, so a step that grows with the
    crystal shows here (the probe of 20 000 records is in the pull request of point c)."""
    server, b = two["server"], two["b"]
    admin = two["world"]["admin"]["agent"]
    bodies = [doc(f"Запись {i}", summary_plain={"ru": f"Текст {i}"}, tags=[f"t{i % 50}"]) for i in range(FIRST_READ)]
    ids = [None] * FIRST_READ
    for at in range(0, FIRST_READ, 500):
        if own:
            done = records.commit(b.conn, [records.Item("atom", x) for x in bodies[at:at + 500]], agent=b.agent)
            ids[at:at + 500] = [r.record_id for r in done.revisions]
        records.commit(server, [records.Item("atom", x, i) for x, i in zip(bodies[at:at + 500], ids[at:at + 500])],
                       agent=admin, keep_ids=own)
    start = time.perf_counter()
    b.exchange()
    took = time.perf_counter() - start
    print(f"\nfirst read of {FIRST_READ} records ({'own copies here' if own else 'empty base'}): {took:.1f} s, "
          f"{1000 * took / FIRST_READ:.2f} ms a record")
    assert b.conn.execute("SELECT count(*) FROM atom WHERE crystal = %s", (b.crystal,)).fetchone()[0] >= FIRST_READ
    if own:
        assert b.conn.execute("SELECT count(*) FROM version_pair WHERE crystal = %s AND mine = ANY(%s)",
                              (b.crystal, ids)).fetchone()[0] == FIRST_READ
    assert took / FIRST_READ < PER_RECORD, took
