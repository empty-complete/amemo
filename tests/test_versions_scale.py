"""20 000 own and 20 000 cloud records (plan part 3, (b): «the counts of a crystal of 20 000 records in one
statement each»): the summary of the crystal, the state of one record, a search and the map. Each must answer in
about a second; the times are printed for the pull request."""
import time
from pathlib import Path

import pytest

from amemo import api, crystals, db, embed, find, folders, identity, needs, recipes, records, review, search
from amemo.catalyst import credits
from amemo.check import Proposal, level1, level4
from amemo.check.report import Report
from amemo.ids import uuid7
from amemo.maintenance import runs
from amemo.versions import store, view
from check_support import CHECK_PACK
from conftest import FakeProvider
from pace import pace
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
# the search window asks at every letter; above this the titles need an index
FIND_LIMIT = 0.3
FIND = "search window"
WINDOW = 10_000
DOCUMENTS = 3_000                              # files with a card, beside them; 300 more have none
PERSON = "person:ann"
INITIALS = "АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЭ"                # 25: with a second one, 625 people of one surname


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


def package_report(size: int = 500) -> dict:
    """The check report of a package of size records, each like five others: hundreds of kilobytes, as the check of a
    large package leaves it. A list once opened it about four times for each of its records (0082)."""
    issues = [{"level": 4, "severity": "info", "code": "related", "where": f"items[{i}]",
               "message": "Similar records already exist: link them or refer to them.",
               "details": {"candidates": [{"ref": f"atm:{uuid7()}", "channel": "text", "score": 60 + i % 30,
                                           "suggest": "link"} for _ in range(5)]}} for i in range(size)]
    return {"format": "amem.check/1", "levels": dict.fromkeys("1234", "done"), "issues": issues, "degraded": [],
            "templates": [], "records": [{"label": f"items[{i}]", "ref": f"atm:{uuid7()}"} for i in range(size)]}


def timed(name: str, call, times: dict):
    best = None
    for _ in range(3):                        # the best of three: the first warms the caches of the database
        start = time.perf_counter()
        out = call()
        took = time.perf_counter() - start
        best = took if best is None else min(best, took)
    times[name] = best
    return out


def plan(kb, monkeypatch, name: str, call, having: str = "") -> None:
    """Print how PostgreSQL ran the longest statement of a call, of those that hold the text having."""
    asked, plain = [], kb.execute
    with monkeypatch.context() as watched:
        watched.setattr(kb, "execute", lambda q, *args, **kw: (asked.append((q, args)), plain(q, *args, **kw))[1])
        call()
    query, args = max((one for one in asked if having in str(one[0])), key=lambda one: len(str(one[0])))
    print(f"\nplan of {name}:")
    for (line,) in kb.execute("EXPLAIN (ANALYZE, BUFFERS) " + query, *args).fetchall():
        print(f"  {line[:160]}")


def library(kb) -> None:
    """Files and their cards, as an import of a folder leaves them; 300 of the files have no card."""
    kb.execute("INSERT INTO object (id, kind, original_name, created_at) SELECT uuidv7(), 'file', "
               "'Отчёт ' || i || '.pdf', now() FROM generate_series(1, %s) i", (DOCUMENTS + 300,))
    kb.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) SELECT id, 'file', 1, "
               "'sha256:' || encode(sha256(id::text::bytea), 'hex'), 100000, now() FROM object")
    files = kb.execute("SELECT object_id, digest FROM object_version ORDER BY object_id LIMIT %s", (DOCUMENTS,))
    many(kb, [{"kind": "document", "label": {"ru": f"Отчёт {i}"}, "bib": {"type": "report", "title": f"Отчёт {i}"},
               "tags": [f"t{i % 50}"], "sources": [{"object": f"obj:{o}", "object_version": 1, "digest": d}]}
              for i, (o, d) in enumerate(files.fetchall())])


@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
def test_each_record_filter_answers_in_200_ms(scale_kb, monkeypatch):
    kb, times = scale_kb, {}
    [project] = many(kb, [{"kind": "project", "label": {"ru": "Участок"}}])
    items = [{**note(i), "about": [f"atm:{project}"]} for i in range(N - 1)]
    items[0]["body"] = {"en": "It stands over the canal. " * 40}
    many(kb, items)
    kb.execute("ANALYZE")
    runs.set_executor(kb, "linker", "codex:gpt-5.5")
    runs.set_flags(kb, enabled=True)
    runs.set_when(kb, "now")
    call = needs.Call(kb, identity.ensure(kb, PERSON), PERSON)
    start = time.perf_counter()
    needs.warm_tidy(call)
    print(f"tidy count (background): {time.perf_counter() - start:.3f} s")
    [offer] = timed("tidy", lambda: needs._tidy(call), times)
    assert offer.n == 1
    print(f"tidy count (New): {times['tidy']:.3f} s")
    for field in ("author", "tag", "project", "subject", "kind", "status", "crystal"):
        def count(by=field):
            return api.record_counts(kb, by=by, author="library", owner=PERSON)
        result = timed(field, count, times)
        assert result[field]["items"]
        print(f"record counts ({field}): {times[field]:.3f} s")
        if times[field] >= 0.2:
            plan(kb, monkeypatch, field, count, "GROUP BY id")
    assert max(times.values()) < 0.2 * pace(kb), times


@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
def test_the_search_window_answers_a_letter_in_time(scale_kb, monkeypatch):
    """GET /find of the own app at 10 000 records, a mark on each, and 3 000 documents: a title, one letter, words that
    stand only in the text of every record, a word of no record (every step runs), a document, a filter. The plans of
    the titles, the words and the documents are printed: an index is made only when they show the need."""
    kb, times = scale_kb, {}
    many(kb, [{**note(i), "codes": [f"МК-{i}"]} for i in range(WINDOW)], check_report=package_report())
    library(kb)
    kb.execute("ANALYZE")                      # a living base has its statistics from autovacuum
    for name, asked in (("a title", {"q": "Запись 12"}), ("one letter", {"q": "з"}), ("words", {"q": "порядок обх"}),
                        ("nothing", {"q": "насосная"}), ("a document", {"q": "Отчёт 12"}),
                        ("documents alone", {"q": "Отчёт 12", "groups": ["documents"]}),
                        ("documents under a filter", {"q": "Отчёт", "tag": ["t7"]}),
                        ("a filter", {"q": "обх", "tag": ["t7"]}), ("a filter alone", {"tag": ["t7"]})):
        found = timed(name, lambda: find.find(kb, documents=True, **asked), times)
        group = "documents" if "document" in name else "records"
        assert bool(found[group]["items"]) == (name != "nothing"), name
    plan(kb, monkeypatch, "the titles", lambda: find.find(kb, "Запись 12"), "search_code")
    plan(kb, monkeypatch, "the words", lambda: find.find(kb, "порядок обх"), "ts_rank_cd")
    plan(kb, monkeypatch, "the documents", lambda: find.find(kb, "Отчёт 12", documents=True), "x.label")
    print(f"\nsearch window at {WINDOW} records and {DOCUMENTS} documents (seconds):")
    for name, took in times.items():
        print(f"  {name}: {took:.3f}")
    assert max(times.values()) < FIND_LIMIT * pace(kb), times


@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
def test_twenty_thousand_records_answer_within_a_second(scale_kb, monkeypatch):
    kb = scale_kb
    lab = cloud_crystal(kb)
    checked = package_report()
    mine = many(kb, [note(i) for i in range(N)], check_report=checked)
    clouds = twins(kb, mine, lab, check_report=checked)
    # other members' records: cloud rows that have no pair and never will (actions-11)
    many(kb, [{**note(N + i), "label": {"ru": f"Чужая {i}"}} for i in range(N)], crystal=lab, agent="model:server",
         check_report=checked)
    # the same folder imported here and on the server under another vault name: equal records written apart, no
    # pairs (view-r4-equal-square: the row «equal» once grew with the square of their number)
    equal = [{"kind": "note", "label": {"ru": f"Равная {i}"}, "summary_plain": {"ru": f"Записано отдельно {i}"},
              "basis": "author"} for i in range(EQUAL)]
    many(kb, equal, check_report=checked)
    many(kb, equal, crystal=lab, agent="model:server", check_report=checked)
    # a member changed 1000 of them on the server, and I changed 500 others here
    payloads = dict(kb.execute("SELECT atom_id, payload FROM atom_current WHERE atom_id = ANY(%s)",
                               (clouds[:1000] + mine[1000:1500],)).fetchall())
    edit_many(kb, {c: {**payloads[c], "summary_plain": {"ru": "изменено на сервере"}} for c in clouds[:1000]},
              check_report=checked)
    edit_many(kb, {m: {**payloads[m], "summary_plain": {"ru": "изменено здесь"}} for m in mine[1000:1500]},
              agent=PERSON, check_report=checked)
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

    def timed_part(owner, name):               # the parts of the first summary and of the full map, printed below
        inner = getattr(owner, name)

        def call(*args, **kw):
            t0 = time.perf_counter()
            try:
                return inner(*args, **kw)
            finally:
                parts[name] = parts.get(name, 0.0) + time.perf_counter() - t0
        monkeypatch.setattr(owner, name, call)

    def proposed(body):                        # a new record as the check of a package sees it
        batch = level1.check(kb, [Proposal("atom", body)], [], Report())
        assert batch.items[0].ok
        return batch
    for name in ("_pairs_by_id", "_found_in_crystal", "_make_pairs", "_analyze_pairs", "settle_sent",
                 "crystal_pairs_split", "facts", "move_silently", "stamp", "equal_candidates"):
        timed_part(store, name)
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
    page = timed("list of all crystals", lambda: api.record_list(kb, limit=50), times)
    plan(kb, monkeypatch, "who wrote the records of a page",
         lambda: credits.current(kb, [r["ref"] for r in page["items"]]))
    # who wrote a text is asked of every record of the base here: printed, not bounded
    found = timed("  list, the filter «Агенты»",
                  lambda: api.record_list(kb, author="agents", owner=PERSON, limit=50), times)
    assert len(found["items"]) == 50
    # the places that fold the versions of the whole base (round 4: lists, search, maps)
    row = timed(f"row «equal» ({EQUAL} equal records written apart)", lambda: view.row_keys(kb, lab, "equal"), times)
    assert len(row) == EQUAL
    timed("folder tree", lambda: folders.tree(kb), times)
    # what an export would take, asked while the person chooses (POST /bundles/count): a version in a cloud crystal and
    # the own one are one record
    counted = timed("count of an export", lambda: api.bundle_count(kb, selection={}, private=True), times)
    assert counted == {"records": 2 * N + 2 * EQUAL, "outdated": 0, "private": 0}
    plan(kb, monkeypatch, "the count of an export", lambda: api.bundle_count(kb, selection={}, private=True))
    counted = timed("count of an export, one tag", lambda: api.bundle_count(kb, selection={"tags": ["t7"]}), times)
    assert counted["records"] == 2 * N // 50
    two = ["mine", "agents"]                                      # printed, as the filter «Агенты» above
    for name, call in (("list", lambda: api.record_list(kb, author=two, owner=PERSON, limit=50)),
                       ("folder tree", lambda: folders.tree(kb, author=two, owner=PERSON)),
                       ("count of an export", lambda: api.bundle_count(kb, selection={"authors": two}, person=PERSON))):
        timed(f"  {name}, two authors", call, times)
    found = timed("suggestions while typing", lambda: api.suggest(kb, q="Запись 1"), times)
    assert len({s["ref"] for s in found}) == len(found)
    # the newest matches of «Запись 2» are cloud rows edited on the server (clouds[:1000]) whose own versions pass
    # too, so the second read of suggestions runs (r5-suggest-second-read-rebuilds-current-view)
    found = timed("suggestions whose newest matches are cloud rows", lambda: api.suggest(kb, q="Запись 2"), times)
    own = {f"atm:{m}" for m in mine}
    assert found and all(s["ref"] in own for s in found)
    # the same window over the whole base, versions folded; the tags are read by the query of GET /tags, printed only
    for q in ("запись", "Запись 1234", "порядок обх"):
        shown = timed(f"{FIND}: {q}", lambda: find.find(kb, q, groups=["records"]), times)["records"]["items"]
        assert shown and len({item["ref"] for item in shown}) == len(shown)
    timed(f"  {FIND}: tags", lambda: find.find(kb, "t1", groups=["tags"]), times)
    # slow before round 4 already, at the same size (probe of f5fd0a81: 1.5 s and 239 s): printed, not bounded here;
    # the fold of versions adds no pass over the base to them
    for name, call in (("role summary", lambda: api.graph_roles(kb, owner=PERSON)),
                       ("thoughts of the capture field", lambda: api.thought_suggestions(kb, "порядок обхода"))):
        start = time.perf_counter()                  # once: the thoughts take minutes at this size
        call()
        times[f"  known before round 4: {name}"] = time.perf_counter() - start
    timed("map around one record", lambda: api.graph(kb, ref=f"atm:{mine[7]}"), times)
    # the check of a new record, at home on each save and on the server for each record received: its label shares a
    # word with half of the base
    new = proposed({**note(3 * N), "label": {"ru": "Запись об обходе"}})
    timed("check of one new record", lambda: level4.check(kb, new, Report()), times)
    # the home map asks for every node: printed once with its parts, compared with the base in the pull request. The
    # rule for a20: a part that takes more than about half of the time gets a repair of its own query; when none does,
    # the map stays as it is
    whole = ((recipes, "overview"), (api, "_fold_versions"), (api, "_labels"), (credits, "current"),
             (crystals, "of_records"))
    for owner, name in whole:
        timed_part(owner, name)
    parts.clear()
    start = time.perf_counter()
    full = api.graph(kb, limit="all")
    times["  full map (limit all, with links and folders)"] = time.perf_counter() - start
    times.update({f"  of the full map: {name}": parts[name] for _, name in whole})
    assert full["edges"] and not full["truncated"]
    # the two channels of that check apart, for a record and for a person whose surname 625 people have
    many(kb, [{"kind": "person", "label": {"ru": f"Соколов {a}. {b}."}} for a in INITIALS for b in INITIALS])
    person = proposed({"kind": "person", "label": {"ru": "Соколов Иван Петрович"}})
    for name, batch in (("a record", new), ("a person", person)):
        near = timed(f"  check of {name}: by text", lambda: level4._text_rows(kb, batch.items[0]), times)
        assert len(near) == level4.CANDIDATES
        said = Report()
        timed(f"  check of {name}: by name",
              lambda: level4._names_channel(kb, batch.items, said, mode="warn", crystal=None), times)
        assert bool(said.issues) == (batch is person)
    # by meaning: printed only, the query changes when its plan shows that the texts of the base are what it waits for
    fake = FakeProvider()
    model = embed._model_row(kb, embed.register_model(kb, fake)["id"])
    texts = kb.execute("SELECT target, record_id, revision_id, document FROM search_document ORDER BY record_id "
                       "LIMIT 2000").fetchall()
    embed._write_embeddings(kb, model, texts, [fake.vector(t[3]) for t in texts])
    kb.execute("UPDATE embedding_model SET active = true WHERE id = %s", (model[0],))
    plan(kb, monkeypatch, f"the check by meaning, {len(texts)} vectors", lambda: search._vector(
        kb, fake.vector("Запись об обходе"), model[0], target="atom", kind="note", statuses=level4.LIVE, cards=False))
    # the update 0082 falls on the first start: the table of the packages is written anew and an index is built
    size = kb.execute("SELECT pg_size_pretty(pg_total_relation_size('changeset'))").fetchone()[0]
    kb.execute("DROP INDEX atom_revision_old_import")
    kb.execute("ALTER TABLE changeset DROP COLUMN report_format")
    update = Path(db.__file__).with_name("sql").joinpath("0082_report_format.sql").read_text(encoding="utf-8")
    start = time.perf_counter()
    kb.execute(update)
    times[f"  the update 0082 (table of packages: {size})"] = time.perf_counter() - start
    print("\nversions at 20 000 + 20 000 records (seconds):")
    for name, took in times.items():
        print(f"  {name}: {took:.3f}")
    stretch = pace(kb)
    slow = {k: v for k, v in times.items() if not k.startswith(" ")
            and v > stretch * (FIRST_LIMIT if k == FIRST else FIND_LIMIT if k.startswith(FIND) else LIMIT)}
    assert not slow, slow


FIRST_READ = 2_000
PER_RECORD = 0.030                            # seconds per record on a runner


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
