"""Original authorship and the All / Mine / AI search scope (personal memory spec §3, stage 2)."""
import hashlib
import uuid
from datetime import datetime, timezone

import pytest
from psycopg.types.json import Jsonb

from amemo import api, authorship, bundle, db, folders, identity, ids, records
from amemo.catalyst import credits
from amemo.records import Item

OWNER, OTHER, MODEL = "person:ann", "person:bob", "model:writer"
V1 = "/api/v1"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def note(text, *, key=None, kind="fact"):
    payload = {"kind": kind, "label": {"ru": text}, "summary_plain": {"ru": text}}
    if key:
        payload["key"] = key
    return Item("atom", payload)


def write(conn, text, agent, **kw):
    done = records.commit(conn, [note(text, **kw)], agent=agent)
    return f"atm:{done.revisions[0].record_id}"


def edit(conn, ref, text, agent):
    record_id = uuid.UUID(ref.split(":", 1)[1])
    payload = {"kind": "fact", "label": {"ru": text}, "summary_plain": {"ru": text}}
    records.commit(conn, [Item("atom", payload, record_id=record_id)], agent=agent)


def migrated(conn, text):
    """A record written by a migration of an older base: who wrote it is not known."""
    activity = ids.uuid7()
    conn.execute("INSERT INTO activity (id, kind, label, started_at) VALUES (%s, 'migration', 'legacy', %s)",
                 (activity, datetime.now(timezone.utc)))
    done = records.commit(conn, [note(text)], agent=OWNER, activity=activity)
    return f"atm:{done.revisions[0].record_id}"


def refs(result):
    return [item["ref"] for item in result["items"]]


def test_upgrade_reads_the_current_and_opened_revision_independently(pg, migrations_before):
    with migrations_before("0047_catalyst_credit.sql"):
        db.prepare(pg)
        ref = write(pg, "Owner text", OWNER)
        edit(pg, ref, "Agent text", MODEL)
        unknown = migrated(pg, "Migrated text")
    db.prepare(pg)
    assert credits.current_writer(pg, ref) == MODEL
    assert authorship.origins(pg, [ref]) == {ref: OWNER}
    assert api.record(pg, ref, revision=1)["credit"]["writer"] == OWNER
    assert api.record(pg, ref)["credit"]["observed_model"] is None
    assert credits.current_writer(pg, unknown) is None


def test_pending_and_declined_edits_do_not_change_scopes_or_memory(kb):
    from amemo.agents import memory
    ref = write(kb, "Original bracket", OWNER)
    atom = uuid.UUID(ref[4:])
    keeper = authorship.KEEPER_AGENT
    for accept in (False, True):
        pending = records.commit(kb, [Item("atom", note(f"Revised bracket {accept}").payload,
                                           atom, review_state="pending", checkpoint=True)], agent=keeper).revisions[0]
        assert api.record(kb, ref, revision=pending.n)["credit"]["writer"] == keeper
        assert credits.current_writer(kb, ref) == OWNER
        assert refs(api.record_list(kb, author="mine", owner=OWNER, limit=1)) == [ref]
        records.decide(kb, "atom", pending.revision_id, accept, agent=OWNER)
        assert credits.current_writer(kb, ref) == (keeper if accept else OWNER)
    assert api.graph(kb, author="keeper", limit=1)["nodes"][0]["ref"] == ref
    assert not api.graph(kb, author="mine", owner=OWNER, limit=1)["nodes"]
    assert refs(api.search(kb, "bracket", agent=OWNER, author="keeper", limit=1)) == [ref]
    assert not memory.recall(kb, "bracket")
    assert refs(api.record_list(kb, author="library")) == [ref]
    assert not refs(api.record_list(kb, author="memory"))
    events = api.history(kb, ref)["events"]
    assert [e["credit"]["writer"] for e in events if e["type"] == "revision"] == [OWNER, keeper, keeper]
    assert all(e["agent"] == OWNER for e in events if e["type"] == "review")


def test_only_observed_run_metadata_reaches_the_credit(kb, store):
    from amemo.agents import memory
    from amemo.catalyst import destinations, memory_policy, scope
    from amemo.maintenance import attest, runs
    destinations.ensure(kb, OWNER)
    memory_policy.set_consent(kb, OWNER, True, 0)
    with scope.operation(kb, OWNER, service=True):
        run = runs.start(kb, role="linker", client="codex", requested="astra-6.3",
                         interval_end=datetime.now(timezone.utc), effort="xhigh", writer_role="researcher")
        ref = memory.write(kb, store, None, "I prefer short titles.", run_id=run, owner=OWNER, sources=[])["ref"]
        assert [item["ref"] for item in memory.recall(kb, owner=OWNER)] == [ref]
        assert not refs(api.record_list(kb, author="agents", owner=OWNER))
    assert refs(api.record_list(kb, author="memory", owner=OWNER)) == [ref]
    assert not refs(api.record_list(kb, author="library", owner=OWNER))
    before = api.record(kb, ref)["credit"]
    assert before["role"] == "researcher" and before["effort"] == "xhigh" and before["observed_model"] is None
    for source in ("claimed", "observed"):
        runs.record_evidence(kb, run, attest.ModelEvidence("codex", "astra-6.3", "astra-6.3",
                                                          source, "a" * 64))
        credit = api.record(kb, ref)["credit"]
        assert credit["observed_model"] == ("astra-6.3" if source == "observed" else None)
        assert not {"client", "provider", "run_id", "requested_model"} & credit.keys()


def test_relay_and_synthesis_use_the_steps_that_wrote_their_words(kb):
    from amemo.maintenance.attest import ModelEvidence

    def authored(text, role, model, effort):
        evidence = ModelEvidence("codex", model, model, "observed", "a" * 64)
        with kb.transaction():
            out = records.commit(kb, [note(text)], agent=authorship.KEEPER_AGENT).revisions[0]
            credits.from_step(kb, out.revision_id, role=role, evidence=evidence, effort=effort)
        return out

    source = authored("Исходный вывод", "researcher", "astra-6.3", "high")
    with kb.transaction():
        relay = records.commit(kb, [note("Исходный вывод")], agent=authorship.KEEPER_AGENT).revisions[0]
        credits.forward(kb, relay.revision_id, source.revision_id)
        with pytest.raises(ValueError, match="unsigned output"):
            credits.forward(kb, relay.revision_id, source.revision_id)
    synthesis = authored("Итог из нескольких наблюдений", "catalyst", "gpt-5.5", "medium")
    agent_refs = {f"atm:{r.record_id}" for r in (source, relay)}
    assert set(refs(api.record_list(kb, author="agents"))) == agent_refs
    assert refs(api.record_list(kb, author="keeper", limit=1)) == [f"atm:{synthesis.record_id}"]
    hits = api.search(kb, "Исходный вывод", agent=OWNER, author="agents")["items"]
    assert {hit["ref"] for hit in hits} == agent_refs and all(hit["author"] == "agent" for hit in hits)
    for revision, role, model, effort in ((source, "researcher", "astra-6.3", "high"),
                                          (relay, "researcher", "astra-6.3", "high"),
                                          (synthesis, "catalyst", "gpt-5.5", "medium")):
        ref = f"atm:{revision.record_id}"
        record = api.record(kb, ref)
        assert record["agent"] == authorship.KEEPER_AGENT
        signature = record["credit"]
        assert (signature["writer"], signature["role"], signature["observed_model"], signature["effort"]) == (
            authorship.KEEPER_AGENT, role, model, effort)
        assert next(e["credit"] for e in api.history(kb, ref)["events"] if e["type"] == "revision") == signature


def test_forward_rejects_changed_text_missing_revision_and_preexisting_operation(kb):
    # Distinct spellings with the same canonical hash still belong to separate authors.
    first = records.commit(kb, [note("caf\u00e9")], agent=OWNER).revisions[0]
    with kb.transaction():
        changed = records.commit(kb, [note("cafe\u0301")], agent=MODEL).revisions[0]
        with pytest.raises(ValueError, match="exact copy"):
            credits.forward(kb, changed.revision_id, first.revision_id)
        with pytest.raises(ValueError, match="source revision does not exist"):
            credits.forward(kb, changed.revision_id, ids.uuid7())
        with pytest.raises(ValueError, match="output revision does not exist"):
            credits.forward(kb, ids.uuid7(), first.revision_id)
    with kb.transaction(), pytest.raises(ValueError, match="current operation"):
        credits.forward(kb, changed.revision_id, first.revision_id)
    assert credits.current_writer(kb, f"atm:{changed.record_id}") == MODEL


def test_execution_credit_requires_server_evidence(kb):
    from amemo.maintenance.attest import ModelEvidence
    with kb.transaction():
        out = records.commit(kb, [note("Unobserved")], agent=authorship.KEEPER_AGENT).revisions[0]
        with pytest.raises(ValueError, match="server executor"):
            credits.from_step(kb, out.revision_id, role="researcher", effort="high",
                              evidence={"source": "observed", "model": "astra-6.3"})
        evidence = ModelEvidence("codex", "astra-6.3", "astra-6.3", "claimed", "a" * 64)
        credits.from_step(kb, out.revision_id, role="researcher", evidence=evidence, effort=None)
    signature = api.record(kb, f"atm:{out.record_id}")["credit"]
    assert signature["role"] == "researcher" and signature["observed_model"] is None and signature["effort"] is None


def test_submit_cannot_choose_writer_or_restore_modified_words(kb, store, docs):
    first = records.commit(kb, [_shared("Original version")], agent=MODEL).revisions[0]
    ref = f"atm:{first.record_id}"
    original = api.record(kb, ref)["payload"]
    records.commit(kb, [_shared("Second version", first.record_id)], agent=OWNER)
    proposal = {"target": "atom", "record_id": ref[4:], "base_revision": 2, "payload": original}
    with pytest.raises(api.BadRequest, match="credit"):
        api.submit(kb, store, docs, agent=OWNER, proposals=[{**proposal, "credit": {"writer": MODEL}}])
    with pytest.raises(api.CheckRejected, match="exact copy"):
        api.submit(kb, store, docs, agent=OWNER, proposals=[
            {**proposal, "restore_revision": 1, "payload": {**original, "body": {"ru": "Changed words."}}}])
    assert credits.current_writer(kb, ref) == OWNER
    api.submit(kb, store, docs, agent=OWNER, proposals=[{**proposal, "restore_revision": 1}])
    restored = api.record(kb, ref)
    assert restored["agent"] == OWNER and restored["credit"]["writer"] == MODEL
    assert restored["credit"]["restored_from"] == str(first.revision_id)


# --- classes ---

def test_original_author_classes_and_agent_edit_keeps_the_owner(kb):
    mine = write(kb, "Своя мысль о креплении", OWNER)
    ai = write(kb, "Вывод агента о креплении", MODEL)
    other = write(kb, "Заметка коллеги о креплении", OTHER)
    old = migrated(kb, "Старая заметка о креплении")
    edit(kb, mine, "Своя мысль о креплении, уточнённая агентом", MODEL)
    edit(kb, ai, "Вывод агента, поправленный человеком", OWNER)

    origins = authorship.origins(kb, [mine, ai, other, old])
    assert origins == {mine: OWNER, ai: MODEL, other: OTHER, old: None}
    assert {ref: authorship.classify(origins[ref], OWNER) for ref in origins} == {
        mine: "owner", ai: "agent", other: "person", old: "unknown"}


def test_classify_does_not_guess_from_a_missing_or_foreign_value():
    assert authorship.classify(None, OWNER) == "unknown"
    assert authorship.classify("person:ann", "person:ann") == "owner"
    assert authorship.classify("model:local", "person:ann") == "agent"
    assert authorship.classify("person:ann", None) == "person"


# --- search scope ---

def test_mine_is_applied_before_the_limit(kb):
    for i in range(6):
        write(kb, f"крепление крепление крепление анкер {i}", MODEL)
    mine = write(kb, "анкер и крепление в бетоне", OWNER)

    everything = api.search(kb, "крепление", agent=MODEL, limit=3)
    assert mine not in refs(everything)

    personal = api.search(kb, "крепление", agent=MODEL, limit=3, author="mine", owner=OWNER)
    assert refs(personal) == [mine]
    assert personal["candidate_count"] == 1
    assert personal["items"][0]["author"] == "owner"


def test_ai_scope_and_all_scope_keep_unknown_and_other_people(kb):
    mine = write(kb, "Мысль о покрытии", OWNER)
    ai = write(kb, "Вывод о покрытии", MODEL)
    other = write(kb, "Коллега о покрытии", OTHER)
    old = migrated(kb, "Старое о покрытии")

    assert set(refs(api.search(kb, "покрытии", agent=OWNER, author="ai", owner=OWNER))) == {ai}
    assert set(refs(api.search(kb, "покрытии", agent=OWNER, author="mine", owner=OWNER))) == {mine}
    found = api.search(kb, "покрытии", agent=OWNER, author="all", owner=OWNER)
    assert set(refs(found)) == {mine, ai, other, old}
    assert {item["ref"]: item["author"] for item in found["items"]} == {
        mine: "owner", ai: "agent", other: "person", old: "unknown"}


def test_unknown_scope_value_is_refused(kb):
    with pytest.raises(api.BadRequest, match="author"):
        api.search(kb, "покрытие", agent=OWNER, author="strangers", owner=OWNER)


@pytest.mark.parametrize("given, written", [
    (None, "all"), ("", "all"), ([], "all"), ("mine", "mine"), ("ai", "ai"), (["agents", "mine"], "mine,agents"),
    ("agents, mine,agents", "mine,agents"), (["ai", "mine"], "mine,agents,keeper"),
    ("others,library", "library,others"), (["person:bob", "mine", MODEL], "mine,model:writer,person:bob"),
    ("mine,agents,keeper,others", "all"), ("library,others,mine,keeper,agents", "library"),
])
def test_the_author_filter_has_one_written_form(given, written):
    assert authorship.check_scope(given) == written


@pytest.mark.parametrize("given", ["strangers", "person:", ["mine", 1], 7, "all,mine", ["memory", "mine"]])
def test_an_author_filter_without_a_meaning_is_refused(given):
    with pytest.raises(ValueError, match="author"):
        authorship.check_scope(given)


def test_several_authors_mean_the_same_in_lists_search_folders_and_the_map(kb):
    """The chosen authors add up, «others» are other people and unknown writers, an id names one writer, and library
    beside them leaves out only Catalyst's memory: its node of the library shows that once."""
    from amemo.agents import memory
    from amemo.catalyst import destinations, scope

    mine, ai = write(kb, "Мысль о покрытии", OWNER), write(kb, "Вывод о покрытии", MODEL)
    shared = write(kb, "Каталист о покрытии", authorship.KEEPER_AGENT)
    other, old = write(kb, "Коллега о покрытии", OTHER), migrated(kb, "Старое о покрытии")
    destinations.ensure(kb, OWNER)
    with scope.operation(kb, OWNER, service=True):
        kept = memory.write(kb, None, None, "Память о покрытии", owner=OWNER, purpose="agreement", sources=())["ref"]
    every = {mine, ai, shared, other, old, kept}

    for who, expected in (
            ("mine", {mine}), ("agents", {ai}), ("keeper", {shared, kept}), ("others", {other, old}),
            ("memory", {kept}), (["mine", "agents"], {mine, ai}), ("ai", {ai, shared, kept}),
            (["ai", "others"], every - {mine}),
            (["mine", "agents", "keeper", "others"], every), (["library", "keeper"], {shared}),
            (["library", "mine", "keeper"], {mine, shared}), ("library", every - {kept}),
            (OTHER, {other}), ([MODEL, "mine"], {mine, ai})):
        listed = api.record_list(kb, author=who, owner=OWNER)
        assert (set(refs(listed)), listed["total"]) == (expected, len(expected)), who
        assert folders.tree(kb, author=who, owner=OWNER)["total"] == len(expected), who
        assert {n["ref"] for n in api.graph(kb, limit="all", author=who, owner=OWNER)["nodes"]} == expected, who
        # Catalyst's memory has a search of its own (search.index)
        found = set(refs(api.search(kb, "покрытии", agent=OWNER, author=who, owner=OWNER)))
        assert found - {kept} == expected - {kept}, who

    # the SQL condition and the class shown at a record are one rule
    for ref, author_class in authorship.classes(kb, every, OWNER).items():
        assert ref in refs(api.record_list(kb, author=authorship.AUTHOR_OF[author_class], owner=OWNER))


def test_a_program_of_several_members_is_one_writer(kb):
    """On a server its name carries the member (identity.on_server); the whole name is the program of that member."""
    anna, bella = (write(kb, f"Вывод о покрытии: {who}", f"{MODEL}.{who}") for who in ("anna", "bella"))
    write(kb, "Другая программа о покрытии", f"{MODEL}-2")
    for who, expected in ((MODEL, {anna, bella}), (f"{MODEL}.anna", {anna})):
        assert set(refs(api.record_list(kb, author=who, owner=OWNER))) == expected
        assert set(refs(api.record_list(kb, writer=who, owner=OWNER))) == expected
    counts = api.record_counts(kb, by="author", owner=OWNER)
    assert counts["author"]["items"] == [{"id": MODEL, "n": 2}, {"id": f"{MODEL}-2", "n": 1}]
    assert refs(api.record_list(kb, author=f"{MODEL}.anna", writer=MODEL, owner=OWNER)) == [anna]


def test_groups_of_authors_and_names_add_up_in_the_writer_filter(kb):
    """The list of all records gets the authors chosen in the search window: groups and names together."""
    mine, agent, other = (write(kb, f"Запись о покрытии: {who}", who) for who in (OWNER, MODEL, OTHER))
    for chosen, expected in ((["mine", "agents"], {mine, agent}), (["others"], {other}),
                             (["agents", OTHER], {agent, other}), (["keeper", OWNER], {mine}),
                             (["keeper", "unknown"], set())):
        assert set(refs(api.record_list(kb, writer=chosen, owner=OWNER))) == expected, chosen
    assert refs(api.record_list(kb, author="agents", writer=["mine", "agents"], owner=OWNER)) == [agent]
    with pytest.raises(api.BadRequest, match="writer"):
        api.record_list(kb, writer=["everybody"], owner=OWNER)


def test_exact_original_phrase_is_found_without_a_model(kb):
    phrase = "Оставил на закладке два слова, вечером нашёл абзац"
    for i in range(4):
        write(kb, f"Закладка и абзац, слово {i}", MODEL)
    mine = write(kb, phrase, OWNER)

    found = api.search(kb, phrase, agent=OWNER, author="all", owner=OWNER, provider=None)
    assert found["semantic"] == "unavailable"
    assert refs(found)[0] == mine
    lower = api.search(kb, phrase.lower(), agent=OWNER, author="mine", owner=OWNER, provider=None)
    assert refs(lower) == [mine]


def test_similar_respects_the_scope(kb):
    mine = write(kb, "Сравнить две идеи рядом", OWNER)
    write(kb, "Две идеи агента рядом", MODEL)
    found = api.similar(kb, agent=OWNER, q="две идеи рядом", author="mine", owner=OWNER)
    assert refs(found) == [mine]


# --- recent Mine and the graph ---

def test_recent_mine_before_a_query(kb):
    first = write(kb, "Первая своя", OWNER)
    write(kb, "Агентская", MODEL)
    write(kb, "Чужая", OTHER)
    second = write(kb, "Вторая своя", OWNER)
    page = api.record_list(kb, author="mine", owner=OWNER)
    assert [item["ref"] for item in page["items"]] == [second, first]
    assert page["total"] == 2
    assert all(item["author"] == "owner" for item in page["items"])
    ai = api.record_list(kb, author="ai", owner=OWNER)
    assert [item["author"] for item in ai["items"]] == ["agent"]


def test_graph_nodes_carry_the_author_class(kb):
    mine = write(kb, "Своя на карте", OWNER)
    ai = write(kb, "Агентская на карте", MODEL)
    old = migrated(kb, "Старая на карте")
    graph = api.graph(kb, limit="all", owner=OWNER)
    assert {node["ref"]: node["author"] for node in graph["nodes"]} == {
        mine: "owner", ai: "agent", old: "unknown"}


# --- trust ---

def test_submit_refuses_a_forged_origin_on_a_new_record(kb, store, docs):
    payload = {"kind": "note", "label": {"ru": "Будто бы моя"}, "summary_plain": {"ru": "Будто бы моя"},
               "provenance": {"origin_agent": OWNER}}
    with pytest.raises(api.BadRequest, match="provenance"):
        api.submit(kb, store, docs, agent=MODEL, proposals=[{"target": "atom", "payload": payload}])


# --- export and import ---

def _export(conn, store, folder):
    return bundle.export(conn, store=store, folder=folder, selection=bundle.Selection(tags=("shared",)),
                         agent=OWNER, with_files=False)


def _shared(text, record_id=None):
    payload = {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "body": {"ru": text + "."},
               "basis": "author", "tags": ["shared"]}
    return Item("atom", payload, record_id=record_id)


def test_bundle_round_trip_keeps_the_original_author(pg, pg2, store, store2, tmp_path):
    db.prepare(pg)
    db.prepare(pg2)
    rid = records.commit(pg, [_shared("Своя мысль")], agent=OWNER).revisions[0].record_id
    records.commit(pg, [_shared("Своя мысль, правка ИИ", rid)], agent=MODEL)
    mine = f"atm:{rid}"

    _export(pg, store, tmp_path / "b")
    bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER)
    assert authorship.origins(pg2, [mine]) == {mine: OWNER}
    assert credits.current_writer(pg2, mine) == MODEL
    hit, = api.search(pg2, "Своя мысль", agent=OWNER, author="agents", owner=OWNER)["items"]
    assert hit["ref"] == mine and hit["credit"]["writer"] == MODEL
    assert not api.search(pg2, "Своя мысль", agent=OWNER, author="mine", owner=OWNER)["items"]


def test_unconfirmed_import_does_not_assign_the_foreign_edits_writer(pg, pg2, store, store2, tmp_path):
    db.prepare(pg)
    db.prepare(pg2)
    rid = records.commit(pg, [_shared("First version")], agent=OWNER).revisions[0].record_id
    records.commit(pg, [_shared("Foreign edit", rid)], agent=MODEL)
    _export(pg, store, tmp_path / "b")
    bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER, trust="review")
    ref = f"atm:{rid}"
    assert authorship.origins(pg2, [ref]) == {ref: OWNER}
    assert api.record(pg2, ref)["credit"]["writer"] is None


def test_old_bundle_without_author_does_not_credit_the_last_editor(pg, pg2, store, store2, tmp_path):
    import json
    db.prepare(pg)
    db.prepare(pg2)
    rid = records.commit(pg, [_shared("Мысль")], agent=MODEL).revisions[0].record_id
    records.commit(pg, [_shared("Мысль, правка", rid)], agent=OWNER)
    _export(pg, store, tmp_path / "b")
    path = tmp_path / "b" / "atoms.jsonl"
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    for row in rows:
        row["revision"].pop("credit")
        row.pop("author", None)                       # a bundle written before the author field existed
    path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8")
    manifest = json.loads((tmp_path / "b" / "manifest.json").read_text(encoding="utf-8"))
    manifest["parts"]["atoms.jsonl"] = hashlib.sha256(path.read_bytes()).hexdigest()
    (tmp_path / "b" / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER)
    assert authorship.origins(pg2, [f"atm:{rid}"]) == {f"atm:{rid}": None}
    assert credits.current_writer(pg2, f"atm:{rid}") is None
    assert pg2.execute("SELECT writer FROM catalyst_credit").fetchone() == (None,)


# --- HTTP ---

@pytest.mark.parametrize("at_top", [True, False])
def test_http_client_cannot_assert_a_researcher_step(serve, pg, at_top):
    db.prepare(pg)
    proposal = {"target": "atom", "payload": _shared("Client text").payload}
    forged = {"writer_role": "researcher", "evidence": {"source": "observed", "model": "astra-6.3"}}
    body = {"proposals": [proposal]}
    (body if at_top else proposal).update(forged)
    response = serve().post(f"{V1}/submit", json=body)
    assert response.status_code == 400 and "credit" in response.text
    assert pg.execute("SELECT count(*) FROM atom_revision").fetchone()[0] == 0


def test_http_search_and_records_take_the_scope(serve, pg):
    db.prepare(pg)
    mine = write(pg, "Своя заметка о кровле", OWNER)
    ai = write(pg, "Заметка агента о кровле", MODEL)
    client = serve()

    found = client.get(f"{V1}/search", params={"q": "кровле", "author": "mine"})
    assert found.status_code == 200, found.text
    assert [(h["ref"], h["author"]) for h in found.json()["items"]] == [(mine, "owner")]
    everything = client.get(f"{V1}/search", params={"q": "кровле"}).json()
    assert {h["ref"]: h["author"] for h in everything["items"]} == {mine: "owner", ai: "agent"}

    recent = client.get(f"{V1}/records", params={"author": "ai"})
    assert recent.status_code == 200, recent.text
    assert [item["ref"] for item in recent.json()["items"]] == [ai]

    bad = client.get(f"{V1}/search", params={"q": "кровле", "author": "strangers"})
    assert bad.status_code == 400

    graph = client.get(f"{V1}/graph", params={"limit": "all"})
    assert graph.status_code == 200, graph.text
    assert {n["ref"]: n["author"] for n in graph.json()["nodes"]} == {mine: "owner", ai: "agent"}

    other = write(pg, "Заметка коллеги о кровле", OTHER)           # several authors: the key repeated or commas
    for chosen in (["mine", "others"], ["others,mine"]):
        both = client.get(f"{V1}/records", params={"author": chosen})
        assert {item["ref"] for item in both.json()["items"]} == {mine, other}, both.text
        assert client.get(f"{V1}/folders", params={"author": chosen}).json()["total"] == 2
        assert client.get(f"{V1}/graph/roles", params={"scope": chosen}).json()["scope"] == "mine,others"


# --- structured import marker (not the free-text reason) ---

def test_a_writer_whose_reason_starts_with_import_keeps_the_author(kb):
    done = records.commit(kb, [note("Импорт мыслей с бумаги")], agent=OWNER, reason="import notes from paper")
    entity = records.commit(kb, [Item("atom", {"kind": "document", "label": {"ru": "Тетрадь"}})],
                            agent=MODEL, reason="import of a notebook")
    mine = f"atm:{done.revisions[0].record_id}"
    thing = f"atm:{entity.revisions[0].record_id}"
    alias = f"ent:{entity.revisions[0].record_id}"          # ent: — постоянный псевдоним atm:
    assert authorship.origins(kb, [mine, thing, alias]) == {mine: OWNER, thing: MODEL, alias: MODEL}


def test_bundle_import_keeps_the_author_of_an_object(pg, pg2, store, store2, tmp_path):
    db.prepare(pg)
    db.prepare(pg2)
    done = records.commit(pg, [
        Item("atom", {"ref": "@s", "kind": "document", "label": {"ru": "Тетрадь наблюдений"}}),
        Item("atom", {"kind": "note", "label": {"ru": "Запись о тетради"}, "summary_plain": {"ru": "Запись о тетради"},
                      "body": {"ru": "Запись."}, "basis": "author", "tags": ["shared"], "about": ["@s"]}),
    ], agent=OWNER)
    thing = f"atm:{done.revisions[0].record_id}"
    note_ref = f"atm:{done.revisions[1].record_id}"
    _export(pg, store, tmp_path / "b")
    bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER)
    assert authorship.origins(pg2, [thing, note_ref]) == {thing: OWNER, note_ref: OWNER}


# --- legacy imports (before amem.import/1) and re-imports ---

FOREIGN_BASE = "01a24244-0000-7000-8000-000000000001"


def _legacy_import(conn, agent=OWNER, *, atom=True, entity=True, base=FOREIGN_BASE):
    """A changeset that an import before the amem.import/1 mark wrote: no check_report; the atom revision carries
    provenance.origin_base (a former object, here entity, had no provenance). Returns (changeset id,
    {name: ref})."""
    items, names = [], []
    if entity:
        items.append(Item("atom", {"ref": "@e", "kind": "document", "label": {"ru": "Чужой журнал"}}))
        names.append("entity")
    if atom:
        payload = {"kind": "note", "label": {"ru": "Чужое наблюдение"}, "summary_plain": {"ru": "Чужое наблюдение"},
                   "provenance": {"origin_base": base, "origin_revision_hash": "sha256:" + "0" * 64,
                                  "origin_agent": OTHER}}
        if entity:
            payload["about"] = ["@e"]
        items.append(Item("atom", payload))
        names.append("atom")
    done = records.commit(conn, items, agent=agent, reason=f"import {base} 2026-11-01T00:00:00+00:00")
    return done.changeset_id, {t: f"atm:{rev.record_id}" for t, rev in zip(names, done.revisions)}


def _history_row(conn, changeset_id, ref, agent, *, n=1, base=FOREIGN_BASE, payload=None):
    prefix, _, record_id = ref.partition(":")
    conn.execute("INSERT INTO import_history (id, changeset_id, target, record_id, origin_base, n, content_hash, "
                 "payload, recorded_at, agent) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, now(), %s)",
                 (ids.uuid7(), changeset_id, authorship._TARGET[prefix], record_id, base, n, "sha256:" + "1" * 64,
                  Jsonb(payload or {}), agent))


def test_legacy_import_without_history_leaves_atom_and_entity_unknown(kb):
    """The 67ac07d import of an atom and an entity together: the atom bears origin_base, the entity bears
    nothing — the shared revision-1 changeset proves both are imported; the importer is not their author."""
    _, made = _legacy_import(kb)
    assert authorship.origins(kb, made.values()) == {made["atom"]: None, made["entity"]: None}
    assert api.record_counts(kb, by="author")["author"]["items"] == [{"id": "unknown", "n": 2}]
    page = api.record_list(kb, author="mine", owner=OWNER)
    assert not set(made.values()) & {item["ref"] for item in page["items"]}
    assert set(refs(api.search(kb, "Чужой журнал", agent=OWNER, author="mine", owner=OWNER))) == set()


def test_legacy_import_with_history_credits_only_its_own_revision_one(kb):
    cs, made = _legacy_import(kb)
    _history_row(kb, cs, made["atom"], OTHER, payload={"kind": "note"})
    _history_row(kb, cs, made["entity"], MODEL)
    assert authorship.origins(kb, made.values()) == {made["atom"]: OTHER, made["entity"]: MODEL}
    counts = api.record_counts(kb, by="author")
    assert {row["id"]: row["n"] for row in counts["author"]["items"]} == {OTHER: 1, MODEL: 1}


def test_legacy_history_of_a_record_the_source_itself_imported_is_not_an_author(kb):
    """In the source base its revision 1 was an import too (origin_base in that payload): the agent there is an
    importer, not the original author."""
    cs, made = _legacy_import(kb, entity=False)
    _history_row(kb, cs, made["atom"], OTHER, payload={"kind": "note", "provenance": {"origin_base": FOREIGN_BASE}})
    assert authorship.origins(kb, [made["atom"]]) == {made["atom"]: None}


def test_legacy_entity_only_import_marked_by_its_review_item_is_unknown(kb):
    from amemo import review
    _, made = _legacy_import(kb, atom=False)
    ent = made["entity"]
    record_id = uuid.UUID(ent.split(":", 1)[1])
    cs, revision = kb.execute("SELECT changeset_id, id FROM atom_revision WHERE atom_id = %s AND n = 1",
                              (record_id,)).fetchone()
    review.insert_item(kb, "atom", record_id, revision, "imported", changeset_id=cs,
                       details={"origin_base": FOREIGN_BASE, "origin_status": "draft", "action": "created"},
                       agent=OWNER, at=datetime.now(timezone.utc))
    assert authorship.origins(kb, [ent]) == {ent: None}


def test_a_local_record_beside_an_edit_of_an_imported_atom_keeps_its_author(kb):
    _, made = _legacy_import(kb, entity=False)
    record_id = uuid.UUID(made["atom"].split(":", 1)[1])
    payload = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]
    payload["label"] = {"ru": "Чужое наблюдение, уточнено"}
    done = records.commit(kb, [Item("atom", payload, record_id=record_id), note("Своя рядом")], agent=OWNER)
    mine = f"atm:{done.revisions[1].record_id}"
    assert authorship.origins(kb, [mine, made["atom"]]) == {mine: OWNER, made["atom"]: None}


def test_a_later_foreign_history_row_does_not_rewrite_a_local_revision_one(kb):
    mine = write(kb, "Своя, потом пришла чужая история", OWNER)
    other_cs = records.new_changeset(kb, agent=MODEL, reason="import someone")
    _history_row(kb, other_cs, mine, MODEL)
    assert authorship.origins(kb, [mine]) == {mine: OWNER}


def test_reimport_with_history_of_present_records_keeps_the_original_author(pg, pg2, store, store2, tmp_path):
    """A → B (B's revision 1 is B's import) → back to A with history: nothing is created, history rows arrive with
    B's revision-1 agent (the importer there). A's own revision 1 still decides the author."""
    db.prepare(pg)
    db.prepare(pg2)
    done = records.commit(pg, [
        Item("atom", {"ref": "@s", "kind": "document", "label": {"ru": "Журнал путника"}}),
        Item("atom", {"kind": "note", "label": {"ru": "Наблюдение путника"}, "summary_plain": {"ru": "Наблюдение"},
                      "body": {"ru": "Наблюдение."}, "basis": "author", "tags": ["shared"], "about": ["@s"]}),
    ], agent=OTHER)
    thing, obs = (f"atm:{done.revisions[0].record_id}", f"atm:{done.revisions[1].record_id}")
    sel = bundle.Selection(refs=(thing, obs))
    bundle.export(pg, store=store, folder=tmp_path / "ab", selection=sel, agent=OTHER, with_history=True)
    bundle.import_(pg2, store2, tmp_path / "ab", agent=OWNER)
    assert authorship.origins(pg2, [thing, obs]) == {thing: OTHER, obs: OTHER}
    bundle.export(pg2, store=store2, folder=tmp_path / "ba", selection=sel, agent=OWNER, with_history=True)
    back = bundle.import_(pg, store, tmp_path / "ba", agent=OTHER)
    assert back.counts["created"] == 0
    assert pg.execute("SELECT count(*) FROM import_history").fetchone()[0] > 0
    assert authorship.origins(pg, [thing, obs]) == {thing: OTHER, obs: OTHER}
    assert {item["ref"] for item in api.record_list(pg, author="mine", owner=OTHER)["items"]} == {thing, obs}


# --- the format of a report in a column of its own (0082) ---

def test_the_kind_of_a_package_is_asked_of_its_column_and_not_of_the_report():
    """A check report takes hundreds of kilobytes: opened for each record of a page, it was the time of the page."""
    asked = (authorship.renamed_sql("c"), authorship.origin_sql("atom", "a.id"),
             authorship.origin_person_sql("atom", "a.id"), credits.writer_sql("a.id"))
    assert all("report_format" in sql and "check_report->>" not in sql for sql in asked)


def test_the_writer_and_the_person_of_every_way_a_text_is_written(kb):
    uids = {agent: str(identity.ensure(kb, agent)) for agent in (OWNER, OTHER)}
    plain, edited, renamed = (write(kb, text, OWNER) for text in ("Своя", "Правленая", "С тегом"))
    edit(kb, edited, "Правленая другим", OTHER)
    records.commit(kb, [Item("atom", note("С тегом").payload | {"tags": ["b"]}, uuid.UUID(renamed[4:]))], agent=OTHER,
                   check_report=authorship.tag_report("a", "b"))
    marked = ids.uuid7()
    report = authorship.import_report(FOREIGN_BASE, {f"atm:{marked}": OTHER}, {f"atm:{marked}": uids[OTHER]})
    records.commit(kb, [Item("atom", note("Из подборки").payload, marked)], agent=OWNER, keep_ids=True,
                   check_report=report)
    brought = write(kb, "Своя, правку принесла подборка", OWNER)
    records.commit(kb, [Item("atom", note("Правка из подборки").payload, uuid.UUID(brought[4:]))], agent=OWNER,
                   check_report=authorship.import_report(FOREIGN_BASE, {}))
    old = _legacy_import(kb, entity=False)[1]["atom"]
    unknown = migrated(kb, "Перенесённая")
    expected = {plain: OWNER, edited: OTHER, renamed: OTHER, f"atm:{marked}": OTHER, brought: None, old: None,
                unknown: None}
    found = credits.current(kb, expected)
    assert {ref: credit["writer"] for ref, credit in found.items()} == expected
    assert {ref: (credit["person"] or {}).get("uid") for ref, credit in found.items()} == {
        ref: uids.get(writer) for ref, writer in expected.items()}
    assert authorship.text_head(kb, renamed[4:])[1:] == (1, OWNER)       # the text is looked for through a rename
    assert authorship.text_head(kb, edited[4:])[1:] == (2, OTHER)
