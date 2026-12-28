"""The joined view of one record and its versions after the second review (2026-12-24, ids view-1, 3–13 and
actions-13): with every record twice here (the own base uploaded and connected), lists, totals, folder and tag
counts, search, similar, the map, pick and the agent tools behave as with one copy; a cloud row steps back only when
its own row is visible, in use, and passes the same filters (view.steps_back_sql)."""
import uuid

import pytest

from amemo import api, cloud_scope, db, folders, lookup, merges, recipes, review, visibility
from amemo.versions import actions, family, store, view
from amemo.ids import uuid7
from check_support import CHECK_PACK
from merge_support import link
from versions_support import cloud_crystal, cloud_edit, head, my_edit, twin, write

PERSON = "person:ann"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def note(text: str, **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author", **extra}


def ref(record_id) -> str:
    return f"atm:{record_id}"


def main_crystal(kb, record_id) -> uuid.UUID:
    return kb.execute("SELECT crystal FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


def listed(page) -> list[str]:
    return [i["ref"] for i in page["items"]]


def connected(kb, crystal, *, sync=True, role="member"):
    """The remote of the cloud crystal: the exchange works (sync on, in_sync) or is turned off."""
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync, sync_state) "
               "VALUES (%s, 'lab', 'https://team.example', 't', %s, %s, %s, %s)",
               (uuid7(), crystal, role, sync, "in_sync" if sync else None))


# --- view-3, actions-13: lists, totals, folders and tags of all crystals ---

def test_a_tag_only_in_the_cloud_lists_the_cloud_row_and_counts_once(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Насос", tags=["общий"]), status="verified")
    cloud = twin(kb, mine, lab)
    cloud_edit(kb, cloud, {"tags": ["общий", "срочно"]})
    page = api.record_list(kb, tag="срочно")
    assert listed(page) == [ref(cloud)] and page["total"] == 1
    counts = {t["tag"]: t["count"] for t in api.tag_counts(kb, all=True)}
    assert counts["срочно"] == 1 and counts["общий"] == 1          # a tag on both versions counts the record once
    choices = api.record_counts(kb, by="tag,crystal")
    assert {x["id"]: x["n"] for x in choices["tag"]["items"]} == {"срочно": 1, "общий": 1}
    assert [x["n"] for x in choices["crystal"]["items"]] == [1, 1]
    page = api.record_list(kb, tag="общий")
    assert listed(page) == [ref(mine)] and page["total"] == 1


def test_a_status_only_in_the_cloud_lists_the_cloud_row(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент"), status="draft")
    cloud = twin(kb, mine, lab, status="verified")
    page = api.record_list(kb, status=["verified"])
    assert listed(page) == [ref(cloud)] and page["total"] == 1
    assert api.record_list(kb)["total"] == 1                          # no filter: the record once, as its own row


@pytest.mark.parametrize("how", ["rejected", "merged"])
def test_a_retired_own_copy_leaves_the_live_cloud_record_in_the_list(kb, how):
    lab = cloud_crystal(kb)
    keep = write(kb, note("Остающаяся"), status="verified")
    mine = write(kb, note("Дубликат"), status="verified")
    cloud = twin(kb, mine, lab)
    if how == "rejected":
        kb.execute("UPDATE atom SET status = 'rejected' WHERE id = %s", (mine,))
    else:
        merges.merge(kb, keep, mine, agent=PERSON)
    page = api.record_list(kb, status=["verified"])
    assert ref(cloud) in listed(page) and page["total"] == 2
    if how == "merged":
        # its later edits are a line of the record that stays
        cloud_edit(kb, cloud, {"summary_plain": {"ru": "Правка Анны"}})
        shown = view.record_versions(kb, keep, agent=PERSON)
        assert shown is not None and shown["other"]["ref"] == ref(cloud)
        lines = view.graph(kb, ref(keep), agent=PERSON)["versions"]
        assert any(line["ref"] == ref(cloud) for line in lines)


def test_the_folder_tree_counts_a_record_and_its_cloud_version_once(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("В папке"), status="verified")
    cloud = twin(kb, mine, lab)
    kb.execute("UPDATE atom SET folder = 'Проекты' WHERE id = ANY(%s)", ([mine, cloud],))
    tree = folders.tree(kb)
    assert tree["total"] == 1
    assert {f["path"]: f["count"] for f in tree["folders"]}["Проекты"] == 1


# --- view-4, view-5, view-9: search, similar, pick ---

def test_a_page_of_ten_hits_holds_ten_records(kb):
    lab = cloud_crystal(kb)
    mine = [write(kb, note(f"Кронштейн усиленный {i}"), status="verified") for i in range(12)]
    for m in mine:
        twin(kb, m, lab)
    found = api.search(kb, "кронштейн усиленный", agent=PERSON, limit=10)
    refs = [h["ref"] for h in found["items"]]
    assert len(refs) == 10 and len(set(refs)) == 10
    assert set(refs) <= {ref(m) for m in mine}


def test_similar_leaves_out_the_other_version_before_the_limit(kb):
    lab = cloud_crystal(kb)
    # the record asked about has the shortest text: every word of it is in the others (the full text channel)
    mine = [write(kb, note("Анкер химический" + (f" усиленный {i}" if i else "")), status="verified")
            for i in range(3)]
    for m in mine:
        twin(kb, m, lab)
    found = api.similar(kb, agent=PERSON, ref=ref(mine[0]), limit=2)
    refs = [h["ref"] for h in found["items"]]
    assert sorted(refs) == sorted(ref(m) for m in mine[1:])


def test_a_word_only_in_the_cloud_version_shows_the_cloud_row_at_the_better_place(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Теплообменник"), status="verified")
    cloud = twin(kb, mine, lab)
    other = write(kb, note("Другая запись"), status="verified")

    def row(r, rank, revision="r"):
        return {"target": "atom", "record_id": str(r), "revision_id": revision, "ref": ref(r), "rank": rank,
                "source_rank": None}
    channels = {"fts": [row(cloud, 1, "c")], "vector": [row(other, 1), row(mine, 2, "m")], "code_exact": []}
    out = view.fold_channels(kb, channels)
    assert [r["ref"] for r in out["fts"]] == [ref(cloud)]
    assert [r["ref"] for r in out["vector"]] == [ref(other), ref(cloud)]
    assert out["vector"][1]["revision_id"] == "c"
    # both matched by words: the own row stands for both, with the better rank of each channel
    channels = {"fts": [row(cloud, 1, "c"), row(mine, 3, "m")], "vector": None}
    out = view.fold_channels(kb, channels)
    assert out["fts"] == [{**row(mine, 1, "m")}] and out["vector"] is None


def test_two_cloud_versions_of_one_record_found_without_the_own_one_show_one_row(kb):
    lab, team = cloud_crystal(kb), cloud_crystal(kb, "team")
    mine = write(kb, note("Теплообменник"), status="verified")
    first, second = twin(kb, mine, lab), twin(kb, mine, team)
    other = write(kb, note("Другая запись"), status="verified")
    hits = [{"ref": ref(second)}, {"ref": ref(other)}, {"ref": ref(first)}]
    assert [h["ref"] for h in view.fold_search(kb, hits)] == [ref(second), ref(other)]
    # with the own one among the hits, it stands for all its versions
    hits = [{"ref": ref(first)}, {"ref": ref(mine)}, {"ref": ref(second)}]
    assert [h["ref"] for h in view.fold_search(kb, hits)] == [ref(mine)]


def test_pick_by_code_and_title_names_one_record(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Профиль AL-6060", codes=["AL-6060"]), status="verified")
    twin(kb, mine, lab)
    assert api.pick(kb, "AL-6060") == ref(mine)
    assert api.pick(kb, "Профиль AL-6060") == ref(mine)


# --- the map ---

def test_the_map_is_full_and_counts_records(kb):
    lab = cloud_crystal(kb)
    mine = [write(kb, note(f"Узел {i}"), status="verified") for i in range(12)]
    for m in mine:
        twin(kb, m, lab)
    shown = api.graph(kb, limit=6)
    assert len(shown["nodes"]) == 6 and shown["total"] == 12 and shown["truncated"] is True
    assert {n["ref"] for n in shown["nodes"]} <= {ref(m) for m in mine}


# --- view-8: «about» and links of the cloud row ---

def test_a_cloud_record_about_a_paired_object_is_found_from_the_own_object(kb):
    lab = cloud_crystal(kb)
    thing = write(kb, {"kind": "note", "label": {"ru": "Теплообменник"}, "basis": "author"}, status="verified")
    cloud_thing = twin(kb, thing, lab)
    about_it = write(kb, note("Замечание коллеги", about=[ref(cloud_thing)]), crystal=lab, agent="model:server",
                     status="verified")
    linked = write(kb, note("Связанная запись коллеги"), crystal=lab, agent="model:server", status="verified")
    link(kb, "see_also", linked, cloud_thing)
    assert ref(about_it) in listed(api.record_list(kb, about=ref(thing)))
    counts = api.record_counts(kb, by="crystal", subject=ref(thing))["crystal"]["items"]
    assert [(item["id"], item["n"]) for item in counts] == [(str(lab), 1)]
    page = api.record_list(kb, subject=ref(thing), crystal=lab)
    assert page["total"] == counts[0]["n"] and listed(page) == [ref(about_it)]
    found = api.search(kb, "замечание коллеги", agent=PERSON, about=ref(thing))
    assert ref(about_it) in [h["ref"] for h in found["items"]]
    ends = [(x["src"], x["dst"]) for x in lookup.links(kb, thing)]
    assert (ref(linked), ref(thing)) in ends


def test_published_subjects_and_projects_have_one_menu_entry_even_in_one_crystal(kb):
    lab = cloud_crystal(kb)
    thing = write(kb, note("Насос"), status="verified")
    project = write(kb, {"kind": "project", "label": {"ru": "Цех"}}, status="verified")
    topics = [ref(twin(kb, item, lab)) for item in (thing, project)]
    write(kb, note("Осмотр", about=topics), crystal=lab, agent="model:server", status="verified")
    for crystal in (None, lab):
        counts = api.record_counts(kb, by="subject,project", crystal=crystal)
        assert counts["project"]["items"] == [{"id": ref(project), "name": "Цех", "n": 2}]
        assert {r["id"]: r["n"] for r in counts["subject"]["items"]} == {ref(thing): 1, ref(project): 1}


def test_a_family_head_with_an_own_copy_counts_once_and_keeps_mentions_of_the_tail(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    body = {"kind": "project", "label": {"ru": "Цех"}, "tags": ["общий"]}
    mine = write(kb, body, status="verified")
    head = twin(kb, mine, a, agent=PERSON)
    tail = write(kb, body, crystal=b, status="verified")
    family.one(kb, head, tail)
    home = main_crystal(kb, mine)
    for places, shown in [(None, mine), ([a, b], head), ([home, a, b], mine)]:
        page = api.record_list(kb, crystal=places)
        assert listed(page) == [ref(shown)] and page["total"] == 1
        counts = api.record_counts(kb, by="kind,status,tag,author,project", crystal=places)
        for field in counts.values():
            assert [r["n"] for r in field["items"]] == [1]
    # Without the intervening head the two remaining rows have no path through the selected crystals.
    assert api.record_list(kb, crystal=[home, b])["total"] == 2
    assert api.record_counts(kb, by="tag", crystal=[home, b])["tag"]["items"] == [{"id": "общий", "n": 2}]
    mention = write(kb, note("Осмотр", about=[ref(tail)]), crystal=b, status="verified")
    assert api.record_counts(kb, by="subject")["subject"]["items"] == [{"id": ref(mine), "name": "Цех", "n": 1}]
    assert listed(api.record_list(kb, subject=ref(mine))) == [ref(mention)]
    assert view.versions_of(kb, [tail]) == {head: tail, mine: tail}
    with visibility.using([home, b]):
        assert view.versions_of(kb, [tail]) == {}
        assert api.record_list(kb, subject=ref(mine))["total"] == 0


# --- view-1, view-10: a disconnected crystal ---

def test_a_disconnected_crystal_names_no_missing_row_and_hides_from_a_narrow_chat(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Своя версия"), status="verified")
    cloud = write(kb, note("Своя версия"), crystal=lab, agent="model:server", status="verified")
    wire = uuid.uuid4()                   # «Вести свою версию»: the pair's wire id is not the own id
    store.make_pair(kb, mine, lab, wire, cloud, "own")
    kb.execute("UPDATE version_pair SET cloud = NULL WHERE mine = %s", (mine,))     # the copy is gone
    every = frozenset(r[0] for r in kb.execute("SELECT id FROM crystal"))
    with visibility.using(every):
        got = cloud_scope.clean(kb, cloud_scope.Scope(every), {"records": [api.record_for_agent(kb, ref(mine))]})
    assert len(got["records"]) == 1
    assert got["records"][0]["versions"]["other"]["ref"] == ref(mine)
    main = main_crystal(kb, mine)
    with visibility.using([main]):
        assert view.record_versions(kb, mine, agent="model:cloud-claude") is None
        got = cloud_scope.clean(kb, cloud_scope.Scope(frozenset([main])),
                                {"records": [api.record_for_agent(kb, ref(mine))]})
    assert len(got["records"]) == 1 and "versions" not in got["records"][0]


def test_sync_off_is_disconnected(kb):
    lab = cloud_crystal(kb)
    connected(kb, lab, sync=False)            # sync.disable keeps the remote row: sync off, sync_state NULL
    assert view._remote(kb, lab)["connection"] == "disconnected"
    kb.execute("UPDATE remote SET sync = true WHERE crystal = %s", (lab,))
    assert view._remote(kb, lab)["connection"] == "online"


# --- view-6: a waiting proposal is a label, not a state ---

def _proposal(monkeypatch, *, mine: bool):
    real = store._proposals

    def fake(conn, out):
        real(conn, out)
        for f in out:
            if f.cloud is not None:
                f.proposal = {"item": uuid.uuid4(), "agent": PERSON, "at": None, "mine": mine,
                              "revision": uuid.uuid4()}
    monkeypatch.setattr(store, "_proposals", fake)


def test_a_waiting_proposal_of_mine_offers_no_update_and_a_new_edit_sends_again(kb, monkeypatch):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Порядок"), status="verified")
    twin(kb, mine, lab)
    connected(kb, lab)                        # after the cloud row is written: then its rows change only by sync
    my_edit(kb, mine, {"summary_plain": {"ru": "Порядок, мой вариант"}})
    (f,) = store.record_facts(kb, mine)
    store.answer(kb, f.pair, "send", agent=PERSON, seen_key=f.cloud.key, seen_revision=uuid.uuid4(),
                 mine_before=f.own.revision, mine_after=f.own.revision)
    _proposal(monkeypatch, mine=True)
    shown = view.record_versions(kb, mine, agent=PERSON)
    assert shown["other"]["state"] == "suggested_mine"
    assert shown["can"]["update"] is False and shown["can"]["send"] is False
    my_edit(kb, mine, {"summary_plain": {"ru": "Порядок, ещё правка"}})
    shown = view.record_versions(kb, mine, agent=PERSON)
    assert shown["can"]["send"] is True and shown["can"]["update"] is False


def test_another_members_proposal_keeps_merge_keep_and_the_mark(kb, monkeypatch):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Порядок"), status="verified")
    cloud = twin(kb, mine, lab)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Порядок, правка Анны"}})
    _proposal(monkeypatch, mine=False)
    shown = view.record_versions(kb, mine, agent=PERSON)
    assert shown["other"]["state"] == "suggested_other"
    assert shown["can"]["update"] and shown["can"]["merge"] and shown["can"]["keep"]
    assert view.other_versions(kb, [ref(mine)])[ref(mine)]["state"] == "newer"
    assert [v["state"] for v in view.for_agent(kb, mine)] == ["newer"]


# --- view-12: no trace of a hidden version in a status reason ---

def test_a_narrow_chat_reads_no_revision_in_the_reason_of_a_lowered_status(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Порядок"), status="verified")
    cloud = twin(kb, mine, lab)
    rev = cloud_edit(kb, cloud, {"summary_plain": {"ru": "там"}}, status="needs_review")
    actions.take(kb, ref(mine), {"revision": str(rev), "head": str(head(kb, mine)[0])}, agent=PERSON)
    assert head(kb, mine)[3] == "needs_review"

    def reasons():
        return [e["reason"] for e in recipes.what_changed(kb, ref=ref(mine))["events"]
                if e["type"] == "status" and isinstance(e.get("reason"), str)]
    assert any(r.startswith("versions: take") for r in reasons())         # the person's own history keeps it
    with visibility.using([main_crystal(kb, mine)]):
        narrow = reasons()
    assert "update" in narrow and not any(str(r).startswith("versions") for r in narrow)


# --- view-13: the list of one summary row ---

def test_the_next_page_of_a_summary_row_skips_nothing_after_an_update(kb):
    lab = cloud_crystal(kb)
    mine = [write(kb, note(f"Запись {i}"), status="verified") for i in range(3)]
    clouds = [twin(kb, m, lab) for m in mine]
    heads = {}
    for c in clouds:
        heads[c] = cloud_edit(kb, c, {"summary_plain": {"ru": f"новое {c}"}})
    first = api.record_list(kb, versions="newer", crystal=str(lab), limit=1)
    assert first["total"] == 3 and first["next_cursor"]
    shown = uuid.UUID(first["items"][0]["ref"][4:])
    cloud = clouds[mine.index(shown)]
    actions.take(kb, ref(shown), {"revision": str(heads[cloud]), "head": str(head(kb, shown)[0])}, agent=PERSON)
    rest = api.record_list(kb, versions="newer", crystal=str(lab), limit=5, cursor=first["next_cursor"])
    assert sorted(listed(rest)) == sorted(ref(m) for m in mine if m != shown)


# --- VersionPerson.agent: an edit by the person's agent is told apart from the person's own ---

def test_an_edit_by_the_agent_of_a_person_names_both_and_a_narrow_chat_gets_no_model(kb):
    from amemo import identity
    lab = cloud_crystal(kb)
    mine = write(kb, note("Порядок"), status="verified")
    cloud = twin(kb, mine, lab)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "правка агента"}}, agent="model:claude-code")
    ann = identity.show(kb, PERSON)
    kb.execute("UPDATE changeset SET person = %s WHERE id = (SELECT changeset_id FROM atom_current WHERE atom_id = %s)",
               (ann["uid"], cloud))
    shown = view.graph(kb, ref(mine), agent=PERSON)
    [dot] = [n for n in shown["nodes"] if n["current"] and n["line"] != "mine"]
    assert {k: dot["who"][k] for k in ("name", "others", "agent")} == \
        {"name": ann["name"], "others": False, "agent": "model:claude-code"}
    assert set(dot["who"]) == {"name", "uid", "others", "agent", "observed_model", "effort"}
    assert dot["who"]["uid"] == str(ann["uid"])                 # people-repairs-0: the name in «Версии» is pressable
    mine_dot = next(n for n in shown["nodes"] if n["line"] == "mine")
    assert mine_dot["who"]["agent"] is None
    assert view.record_versions(kb, mine, agent=PERSON)["other"]["who"]["agent"] == "model:claude-code"
    with visibility.using(frozenset(r[0] for r in kb.execute("SELECT id FROM crystal"))):
        dot = next(n for n in view.graph(kb, ref(mine), agent=PERSON)["nodes"] if n["id"] == dot["id"])
    assert dot["who"]["agent"] is None and dot["who"]["observed_model"] is None


def test_the_credit_of_a_revision_names_the_model_and_its_effort(kb):
    from amemo.catalyst import credits
    lab = cloud_crystal(kb)
    mine = write(kb, note("Порядок"), status="verified")
    cloud = twin(kb, mine, lab)
    rev = cloud_edit(kb, cloud, {"summary_plain": {"ru": "правка Каталиста"}}, agent="model:claude-code")
    credits.save(kb, rev, {"writer": "model:claude-code", "observed_model": "claude-opus-5-6", "effort": "xhigh"})
    other = view.record_versions(kb, mine, agent=PERSON)["other"]
    assert other["who"]["agent"] == "model:claude-code"
    assert other["who"]["observed_model"] == "claude-opus-5-6" and other["who"]["effort"] == "xhigh"


# --- one own record with a version in each of two cloud crystals, the own row not among the rows ---

def two_clouds(kb, body):
    """An own record with a version in lab and in team: (mine, first, second), first being the cloud version that
    stands for both (in use, then the smaller id)."""
    lab, team = cloud_crystal(kb), cloud_crystal(kb, "team")
    mine = write(kb, body, status="verified")
    clouds = sorted([twin(kb, mine, lab), twin(kb, mine, team)])
    return mine, clouds[0], clouds[1]


def test_lists_and_counts_fold_only_among_the_requested_crystals(kb):
    mine, first, second = two_clouds(kb, note("Насос", tags=["общий"]))
    home, lab, team = [main_crystal(kb, row) for row in (mine, first, second)]
    for places, shown in [([home, team], mine), ([lab, team], first), ([team], second)]:
        page = api.record_list(kb, crystal=places)
        assert listed(page) == [ref(shown)] and page["total"] == 1
        counts = api.record_counts(kb, crystal=places, by="kind,status,tag,author")
        for field in counts.values():
            assert field["items"] and all(item["n"] == 1 for item in field["items"])


def test_two_cloud_versions_fold_into_one_in_the_python_folds(kb):
    mine, first, second = two_clouds(kb, note("Насос"))
    other = write(kb, note("Другая запись"), status="verified")
    assert view.fold_ids(kb, [second, other, first]) == {second}
    assert view.fold_refs(kb, [ref(second), ref(other), ref(first)]) == [ref(other), ref(first)]
    assert view.stepping_back(kb, [mine, first, second]) == {first: mine, second: mine}

    def row(r, rank):
        return {"target": "atom", "record_id": str(r), "revision_id": str(r), "ref": ref(r), "rank": rank,
                "source_rank": None}
    out = view.fold_channels(kb, {"fts": [row(second, 1), row(other, 2), row(first, 3)], "vector": None})
    assert [r["ref"] for r in out["fts"]] == [ref(first), ref(other)] and out["fts"][0]["rank"] == 1
    # the own one only by meaning, the second cloud one by its words: that one stands for all three
    out = view.fold_channels(kb, {"fts": [row(second, 2)], "vector": [row(mine, 1), row(first, 3)]})
    assert [r["ref"] for r in out["fts"]] == [ref(second)]
    assert [(r["ref"], r["rank"]) for r in out["vector"]] == [(ref(second), 1)]


def test_a_tag_only_in_two_cloud_versions_lists_and_counts_the_record_once(kb):
    mine, first, second = two_clouds(kb, note("Насос", tags=["общий"]))
    for cloud in (first, second):
        cloud_edit(kb, cloud, {"tags": ["общий", "срочно"]})
    page = api.record_list(kb, tag="срочно")
    assert listed(page) == [ref(first)] and page["total"] == 1
    counts = {t["tag"]: t["count"] for t in api.tag_counts(kb, all=True)}
    assert counts["срочно"] == 1 and counts["общий"] == 1


def test_a_retired_own_copy_with_two_cloud_versions_shows_one_row_in_lists_and_the_map(kb):
    mine, first, second = two_clouds(kb, note("Дубликат", tags=["метка"]))
    kb.execute("UPDATE atom SET status = 'rejected' WHERE id = %s", (mine,))
    page = api.record_list(kb, status=["verified"])
    assert listed(page) == [ref(first)] and page["total"] == 1
    shown = api.graph(kb)
    assert {n["ref"] for n in shown["nodes"]} & {ref(first), ref(second)} == {ref(first)}
    assert shown["total"] == 1
    assert {t["tag"]: t["count"] for t in api.tag_counts(kb, all=True)}["метка"] == 1


def test_two_cloud_versions_in_another_folder_count_once_in_the_folder_tree(kb):
    mine, first, second = two_clouds(kb, note("В папке"))
    kb.execute("UPDATE atom SET folder = 'Свои' WHERE id = %s", (mine,))
    kb.execute("UPDATE atom SET folder = 'Общие' WHERE id = ANY(%s)", ([first, second],))
    tree = folders.tree(kb)
    counts = {f["path"]: f["count"] for f in tree["folders"]}
    assert counts["Общие"] == 1 and counts["Свои"] == 1 and tree["total"] == 1
