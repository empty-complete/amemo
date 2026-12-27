"""Record versions, review round 4 of PR 253, the part «lists, search, maps» (ids view-r4-*, exposure-r4-3 and
exposure-r4-4): a record with its versions is one record in lists, search, suggestions, links, maps, folders and
the role summary; its links are the links of all its versions, each once; nothing is folded or explained through a
row the caller may not see. Each test fails without its fix; the id of the finding is in its name."""
import re
import uuid
from types import SimpleNamespace

import pytest

from amemo import api, db, folders, lookup, merges, recipes, review, visibility
from amemo.versions import actions, state, store, view
from check_support import CHECK_PACK
from merge_support import link
from versions_support import SERVER, cloud_crystal, cloud_edit, head, many, my_edit, twin, write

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


def listed(page) -> list[str]:
    return [i["ref"] for i in page["items"]]


def main_crystal(kb, record_id) -> uuid.UUID:
    return kb.execute("SELECT crystal FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


def two_clouds(kb, body: dict):
    """An own record with a version in each of two cloud crystals: (own, first cloud, second cloud)."""
    lab, team = cloud_crystal(kb), cloud_crystal(kb, "team")
    mine = write(kb, body, status="verified")
    return mine, twin(kb, mine, lab), twin(kb, mine, team)


def channel_row(record_id, rank, revision=None, source_rank=None) -> dict:
    return {"target": "atom", "record_id": str(record_id), "revision_id": revision or str(record_id),
            "ref": ref(record_id), "rank": rank, "source_rank": source_rank}


def folder_counts(tree) -> dict[str, int]:
    out = {}

    def walk(nodes):
        for node in nodes:
            out[node["path"]] = node["count"]
            walk(node["children"])
    walk(tree["folders"])
    return out


# --- links ---

def test_view_r4_links_twice_a_link_both_versions_have_is_listed_once(kb):
    lab = cloud_crystal(kb)
    a = write(kb, note("Насос"), status="verified")
    b = write(kb, note("Задвижка"), status="verified")
    link(kb, "see_also", a, b)
    a2, b2 = twin(kb, a, lab), twin(kb, b, lab)
    link(kb, "see_also", a2, b2)                    # the same link came back with the uploaded copies
    assert [(x["src"], x["dst"], x["rel"]) for x in lookup.links(kb, a)] == [(ref(a), ref(b), "see_also")]
    assert [(x["src"], x["dst"]) for x in lookup.links(kb, b)] == [(ref(a), ref(b))]


# --- the row «equal» of the summary ---

def test_view_r4_equal_paging_loops_the_second_page_of_equal_records_goes_on(kb):
    lab = cloud_crystal(kb)
    bodies = [note(f"Равная запись {i}") for i in range(60)]
    mine = many(kb, bodies, status="verified")
    many(kb, bodies, crystal=lab, agent=SERVER, status="verified")       # written separately: no pairs
    first = api.record_list(kb, versions="equal", crystal=str(lab), limit=50)
    assert first["total"] == 60 and len(first["items"]) == 50 and first["next_cursor"]
    second = api.record_list(kb, versions="equal", crystal=str(lab), limit=50, cursor=first["next_cursor"])
    assert len(second["items"]) == 10 and second["next_cursor"] is None
    assert set(listed(first)) | set(listed(second)) == {ref(m) for m in mine}


def test_view_r4_equal_square_equal_records_are_matched_one_to_one_by_their_keys(kb):
    """The dictionary match finds what the joined rows found: one to one, an ambiguous name is not offered, and a
    group of equal records that name each other is found together. (The time is in tests/test_versions_scale.py.)"""
    lab = cloud_crystal(kb)
    alone = write(kb, note("Отдельная"), status="verified")
    write(kb, note("Отдельная"), crystal=lab, agent=SERVER, status="verified")
    twice = write(kb, note("Дважды"), status="verified")
    write(kb, note("Дважды"), crystal=lab, agent=SERVER, status="verified")
    write(kb, note("Дважды"), crystal=lab, agent=SERVER, status="verified")
    other = write(kb, note("Иная"), status="verified")
    write(kb, note("Иная", summary_plain={"ru": "другой текст"}), crystal=lab, agent=SERVER, status="verified")
    a = write(kb, note("Узел"), status="verified")
    b = write(kb, note("Деталь", about=[ref(a)]), status="verified")
    ca = write(kb, note("Узел"), crystal=lab, agent=SERVER, status="verified")
    write(kb, note("Деталь", about=[ref(ca)]), crystal=lab, agent=SERVER, status="verified")
    found = {m for m, _ in store.equal_candidates(kb, lab)}
    assert found == {alone, a, b} and twice not in found and other not in found


# --- «Версии» of a record with a merged one ---

def test_view_r4_merged_line_the_version_of_a_merged_record_compares_and_offers_no_action(kb):
    lab = cloud_crystal(kb)
    a = write(kb, note("Насос А"), status="verified")
    b = write(kb, note("Насос Б"), status="verified")
    a2, b2 = twin(kb, a, lab), twin(kb, b, lab)
    rev = cloud_edit(kb, b2, {"summary_plain": {"ru": "изменено на сервере"}})
    merges.merge(kb, a, b, agent=PERSON)
    shown = view.graph(kb, ref(a), agent=PERSON)
    lines = {line["ref"]: line for line in shown["versions"]}
    assert lines[ref(a2)]["can"] == ["compare", "different"]
    assert lines[ref(b2)]["can"] == ["compare"]          # «это разные» would mark the pair of A, not of B
    merged_dots = [n for n in shown["nodes"] if n["line"] == lines[ref(b2)]["id"]]
    assert merged_dots and all(n["can"] == [] for n in merged_dots)
    compared = view.compare(kb, ref(a), str(rev), str(head(kb, a)[0]), agent=PERSON)
    assert compared["same"] is False


# --- the map and the neighbourhood ---

def colleague_about(kb, lab):
    """Own E with its version E' in lab; a colleague's N links to E' (only there); own E links to own M, and E' to
    M' (the link both versions have); own E links to own O only here."""
    e = write(kb, note("Теплообменник"), status="verified")
    m = write(kb, note("Насос"), status="verified")
    o = write(kb, note("Только своя связь"), status="verified")
    link(kb, "see_also", e, m)
    link(kb, "see_also", e, o)
    e2, m2 = twin(kb, e, lab), twin(kb, m, lab)
    link(kb, "see_also", e2, m2)
    n = write(kb, note("Замечание коллеги"), crystal=lab, agent=SERVER, status="verified")
    link(kb, "see_also", n, e2)
    return e, m, o, e2, m2, n


def test_view_r4_map_loses_cloud_links_a_colleagues_link_to_the_cloud_version_keeps_its_line(kb):
    lab = cloud_crystal(kb)
    e, m, o, e2, m2, n = colleague_about(kb, lab)
    shown = api.graph(kb)
    nodes = {x["ref"]: x for x in shown["nodes"]}
    assert ref(e2) not in nodes and ref(m2) not in nodes
    edges = sorted((x["src"], x["dst"]) for x in shown["edges"])
    assert edges == sorted([(ref(n), ref(e)), (ref(e), ref(m)), (ref(e), ref(o))])
    assert nodes[ref(e)]["degree"] == 3 and nodes[ref(m)]["degree"] == 1


def test_view_r4_around_misses_cloud_links_the_neighbours_of_both_versions_are_around_the_record(kb):
    lab = cloud_crystal(kb)
    e, m, o, e2, m2, n = colleague_about(kb, lab)
    around = api.graph(kb, ref=ref(e))
    assert {x["ref"] for x in around["nodes"]} == {ref(e), ref(m), ref(o), ref(n)}
    assert sorted((x["src"], x["dst"]) for x in around["edges"]) == \
        sorted([(ref(n), ref(e)), (ref(e), ref(m)), (ref(e), ref(o))])
    assert around["total"] == 4
    # from the page of the cloud version: the own neighbours of E are there too
    around = api.graph(kb, ref=ref(e2))
    assert {x["ref"] for x in around["nodes"]} == {ref(e2), ref(m), ref(o), ref(n)}


# --- suggestions ---

def test_view_r4_suggestions_twice_a_record_with_a_cloud_version_is_suggested_once(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Насос центробежный"), status="verified")
    cloud = twin(kb, mine, lab)
    assert [s["ref"] for s in api.suggest(kb, q="насос")] == [ref(mine)]
    assert [t["ref"] for t in api.thought_suggestions(kb, "насос центробежный")] == [ref(mine)]
    recent = [t["ref"] for t in api.thought_suggestions(kb, "")]
    assert ref(mine) in recent and ref(cloud) not in recent
    # one crystal chosen: its own rows as they are
    assert [t["ref"] for t in api.thought_suggestions(kb, "насос центробежный", crystal=str(lab))] == [ref(cloud)]


# --- search ---

def test_view_r4_channel_limit_halves_an_uploaded_base_is_searched_as_deep_as_one_copy(kb):
    lab = cloud_crystal(kb)
    mine = []
    for i in range(60):                          # own and cloud rows alternate in id order, as an upload leaves them
        mine.append(write(kb, note(f"Кронштейн усиленный {i}"), status="verified"))
        twin(kb, mine[-1], lab)
    found = api.search(kb, "кронштейн", agent=PERSON, limit=50)
    refs = [h["ref"] for h in found["items"]]
    assert len(refs) == 50 and len(set(refs)) == 50 and set(refs) <= {ref(m) for m in mine}
    assert found["candidate_count"] >= 50


def test_view_r4_search_hides_live_cloud_a_rejected_own_hit_does_not_hide_the_live_cloud_one(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Компенсатор сильфонный"), status="verified")
    cloud = twin(kb, mine, lab)
    kb.execute("UPDATE atom SET status = 'rejected' WHERE id = %s", (mine,))
    hits = [{"ref": ref(mine)}, {"ref": ref(cloud)}]
    assert [h["ref"] for h in view.fold_search(kb, hits)] == [ref(mine), ref(cloud)]
    found = api.search(kb, "компенсатор сильфонный", agent=PERSON, status=["rejected", "verified"])
    assert {h["ref"] for h in found["items"]} == {ref(mine), ref(cloud)}


def test_view_r4_any_word_is_enough_the_exact_code_or_word_of_the_cloud_version_wins(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Профиль"), status="verified")
    cloud = twin(kb, mine, lab)
    # the cloud version has the exact code, the own one only its start
    out = view.fold_channels(kb, {"code_exact": [channel_row(cloud, 1)], "code_prefix": [channel_row(mine, 1)],
                                  "fts": [], "vector": None})
    assert [r["ref"] for r in out["code_exact"]] == [ref(cloud)]
    assert [r["ref"] for r in out["code_prefix"]] == [ref(cloud)]
    # both by any one word: the one with more of the words (the higher match value there) stands
    out = view.fold_channels(kb, {"fts_any": [channel_row(cloud, 1, source_rank=0.4),
                                              channel_row(mine, 2, source_rank=0.1)], "vector": None})
    assert [r["ref"] for r in out["fts_any"]] == [ref(cloud)]
    # every word in the own one, any word in the cloud one: the own one stays
    out = view.fold_channels(kb, {"fts": [channel_row(mine, 3)], "fts_any": [channel_row(cloud, 1)]})
    assert [r["ref"] for r in out["fts"]] == [ref(mine)] and [r["ref"] for r in out["fts_any"]] == [ref(mine)]
    # equally strong: the own one stays, with the better rank of the two
    out = view.fold_channels(kb, {"fts": [channel_row(cloud, 1), channel_row(mine, 2)]})
    assert [(r["ref"], r["rank"]) for r in out["fts"]] == [(ref(mine), 1)]


# --- folders and the role summary ---

def test_view_r4_folder_parent_twice_a_parent_counts_versions_in_two_subfolders_once(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("В папке"), status="verified")
    cloud = twin(kb, mine, lab)
    kb.execute("UPDATE atom SET folder = 'Проекты/А' WHERE id = %s", (cloud,))
    kb.execute("UPDATE atom SET folder = 'Проекты/Б' WHERE id = %s", (mine,))
    counts = {p: n for p, n in folder_counts(folders.tree(kb)).items() if p.startswith("Проекты")}
    assert counts == {"Проекты": 1, "Проекты/А": 1, "Проекты/Б": 1}
    assert api.record_list(kb, folder="Проекты")["total"] == 1


def test_view_r4_roles_count_twice_the_role_summary_counts_a_record_and_its_link_once(kb):
    lab = cloud_crystal(kb)
    a = write(kb, note("Утверждение"), status="verified")
    b = write(kb, note("Уточнение"), status="verified")
    link(kb, "refines", b, a)
    a2, b2 = twin(kb, a, lab), twin(kb, b, lab)
    link(kb, "refines", b2, a2)
    totals = api.graph_roles(kb, owner=PERSON)["totals"]
    assert totals["atoms"] == 2 and totals["pairs"] + totals["unreviewed_pairs"] == 1


# --- two cloud versions of one record ---

def test_view_r4_second_cloud_version_is_the_same_record_from_the_first(kb):
    mine, first, second = two_clouds(kb, note("Анкер химический"))
    for i in range(1, 3):
        write(kb, note(f"Анкер химический усиленный {i}"), status="verified")
    found = [h["ref"] for h in api.similar(kb, agent=PERSON, ref=ref(first), limit=5)["items"]]
    assert ref(second) not in found and ref(mine) not in found and found
    assert kb.execute(f"SELECT {view.paired_sql('%(a)s::uuid', '%(b)s::uuid')}",
                      {"a": first, "b": second}).fetchone()[0] is True
    team = kb.execute("SELECT crystal FROM atom WHERE id = %s", (second,)).fetchone()[0]
    n = write(kb, note("Замечание о второй версии"), crystal=team, agent=SERVER, status="verified")
    link(kb, "see_also", n, second)
    assert (ref(n), ref(first)) in [(x["src"], x["dst"]) for x in lookup.links(kb, first)]


# --- what a narrow caller may learn ---

def test_exposure_r4_3_a_narrow_chat_reads_no_run_or_undo_in_the_reason_of_a_status(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Порядок"), status="verified")
    cloud = twin(kb, mine, lab)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "там"}})
    run = actions.crystal_apply(kb, lab, {"action": "update", "stamp": store.summary(kb, lab)["stamp"]}, agent=PERSON)
    assert run["done"] == 1 and head(kb, mine)[3] == "needs_review"
    actions.undo(kb, {"changeset": run["changeset_id"]}, agent=PERSON)
    assert head(kb, mine)[3] == "verified"
    rev = cloud_edit(kb, cloud, {"summary_plain": {"ru": "ещё раз там"}}, status="needs_review")
    done = actions.take(kb, ref(mine), {"revision": str(rev), "head": str(head(kb, mine)[0])}, agent=PERSON)
    actions.undo(kb, {"changeset": done["changeset_id"]}, agent=PERSON)

    def reasons():
        return [e["reason"] for e in recipes.what_changed(kb, ref=ref(mine))["events"]
                if e["type"] == "status" and isinstance(e.get("reason"), str)]
    told = re.compile(r"^(undo of )?versions\b")
    full = reasons()
    assert any(r.startswith("versions run") for r in full) and any(r.startswith("undo of versions run") for r in full)
    assert any(r.startswith("undo of versions:") for r in full)
    with visibility.using([main_crystal(kb, mine)]):
        narrow = reasons()
    # the neutral word: «versions» itself would tell that another version exists (only these actions write it)
    assert narrow.count("update") == sum(1 for r in full if told.match(r))
    assert not any(told.match(r) for r in narrow)


def test_exposure_r4_4_two_cloud_versions_are_not_one_record_through_a_hidden_own_one(kb):
    lab, team = cloud_crystal(kb), cloud_crystal(kb, "team")
    mine = write(kb, note("Насос", tags=["общий"]), status="verified")
    first, second = sorted([twin(kb, mine, lab), twin(kb, mine, team)])
    cloud_edit(kb, first, {"summary_plain": {"ru": "версия лаборатории"}})
    cloud_edit(kb, second, {"summary_plain": {"ru": "версия команды"}})
    with visibility.using([lab, team]):            # a chat granted both cloud crystals, not my personal one
        page = api.record_list(kb)
        assert set(listed(page)) == {ref(first), ref(second)} and page["total"] == 2
        assert {t["tag"]: t["count"] for t in api.tag_counts(kb, all=True)}["общий"] == 2
        hits = [{"ref": ref(first)}, {"ref": ref(second)}]
        assert [h["ref"] for h in view.fold_search(kb, hits)] == [ref(first), ref(second)]
        assert view.fold_ids(kb, [first, second]) == set()
        out = view.fold_channels(kb, {"fts": [channel_row(first, 1), channel_row(second, 2)]})
        assert [r["ref"] for r in out["fts"]] == [ref(first), ref(second)]
    # with my crystal granted too, they are one record again
    page = api.record_list(kb)
    assert listed(page) == [ref(mine)] and page["total"] == 1


# --- the check of PR 263 at 14c3c613 (review-263) ---

def test_r4v_any_word_tie_shows_cloud_an_equal_text_keeps_the_own_row(kb):
    """A cloud record came first and the person made an own copy of it: the cloud id is smaller, the text the same.
    A question that no record holds as a whole falls back to any of its words; the tie keeps the own row."""
    lab = cloud_crystal(kb)
    body = note("Демпфер насоса", summary_plain={"ru": "Демпфер насоса гасит удары"})
    cloud = write(kb, body, crystal=lab, agent=SERVER, status="verified")
    mine = write(kb, body, status="verified")
    store.make_pair(kb, mine, lab, cloud, cloud, "copy")
    assert cloud < mine
    found = api.search(kb, "какой демпфер стоит у насоса", agent=PERSON)
    assert [h["ref"] for h in found["items"]] == [ref(mine)]


def test_r4v_suggest_only_cloud_rows_an_uploaded_base_suggests_the_own_records(kb):
    """30 paired records whose cloud rows are all newer (a base uploaded as a bundle): the suggestions and the
    thoughts of the capture field name the own records, not the cloud rows."""
    lab = cloud_crystal(kb)
    mine = [write(kb, note(f"Насос {i:02d}"), status="verified") for i in range(30)]
    clouds = {ref(twin(kb, m, lab)) for m in mine}
    own = {ref(m) for m in mine}
    for q in ("насос", ""):
        shown = [s["ref"] for s in api.suggest(kb, q=q)]
        assert len(shown) == api.SUGGEST_LIMIT and set(shown) <= own and not set(shown) & clouds, q
    for text in ("насос", ""):
        thoughts = [t["ref"] for t in api.thought_suggestions(kb, text)]
        assert len(thoughts) == 3 and set(thoughts) <= own, text


def test_view_r5_one_crystal_foreign_lines_the_map_of_one_crystal_draws_only_its_own_links(kb):
    lab = cloud_crystal(kb)
    e = write(kb, note("Теплообменник"), status="verified")
    m = write(kb, note("Насос"), status="verified")
    e2, m2 = twin(kb, e, lab), twin(kb, m, lab)
    link(kb, "see_also", e2, m2)
    link(kb, "refines", e, m)                     # never sent: not a link of the cloud crystal
    around = api.graph(kb, ref=ref(e2), crystal=str(lab))
    assert sorted((x["src"], x["dst"], x["rel"]) for x in around["edges"]) == [(ref(e2), ref(m2), "see_also")]
    around = api.graph(kb, ref=ref(e), crystal=str(main_crystal(kb, e)))
    assert sorted((x["src"], x["dst"], x["rel"]) for x in around["edges"]) == [(ref(e), ref(m), "refines")]


def test_view_r5_around_filter_drops_cloud_a_neighbour_whose_own_version_fails_the_filter_stays(kb):
    lab = cloud_crystal(kb)
    m = write(kb, note("Насос"), status="verified")            # last edited by the person
    m2 = twin(kb, m, lab)                                       # written by a model on the server
    n = write(kb, note("Замечание коллеги"), crystal=lab, agent=SERVER, status="verified")
    link(kb, "see_also", n, m2)
    around = api.graph(kb, ref=ref(n), author="agents", owner=PERSON)
    assert {x["ref"] for x in around["nodes"]} == {ref(n), ref(m2)} and around["total"] == 2
    kb.execute("UPDATE atom SET status = 'needs_review' WHERE id = %s", (m,))
    around = api.graph(kb, ref=ref(n), status=["verified"])
    assert {x["ref"] for x in around["nodes"]} == {ref(n), ref(m2)}
    # with no filter the own version stands for it
    kb.execute("UPDATE atom SET status = 'verified' WHERE id = %s", (m,))
    assert {x["ref"] for x in api.graph(kb, ref=ref(n))["nodes"]} == {ref(n), ref(m)}


def test_view_r5_degree_does_not_fit_lines_the_number_on_a_node_is_the_lines_drawn(kb):
    lab = cloud_crystal(kb)
    e, m, o, e2, m2, n = colleague_about(kb, lab)
    around = api.graph(kb, ref=ref(e))
    assert len(around["edges"]) == 3
    assert {x["ref"]: x["degree"] for x in around["nodes"]}[ref(e)] == 3
    # own A -> B «see_also», and on the server a colleague added A' -> B' «refines»: two lines, two links
    a = write(kb, note("Задвижка"), status="verified")
    b = write(kb, note("Привод"), status="verified")
    link(kb, "see_also", a, b)
    a2, b2 = twin(kb, a, lab), twin(kb, b, lab)
    link(kb, "refines", a2, b2)
    full = api.graph(kb)
    drawn = [x for x in full["edges"] if ref(a) in (x["src"], x["dst"])]
    assert len(drawn) == 2 and {x["ref"]: x["degree"] for x in full["nodes"]}[ref(a)] == 2


def test_view_r5_rank_by_own_degree_a_record_linked_only_through_its_cloud_version_is_picked(kb):
    lab = cloud_crystal(kb)
    e = write(kb, note("Центральная запись"), status="verified")    # no own links
    e2 = twin(kb, e, lab)
    for i in range(6):                                                # colleagues link its cloud version
        c = write(kb, note(f"Запись коллеги {i}"), crystal=lab, agent=SERVER, status="verified")
        link(kb, "see_also", c, e2)
    for i in range(0, 10, 2):                                         # other own records, one link each
        a, b = write(kb, note(f"Своя {i}"), status="verified"), write(kb, note(f"Своя {i + 1}"), status="verified")
        link(kb, "see_also", a, b)
    shown = api.graph(kb, limit=4)
    assert shown["nodes"][0]["ref"] == ref(e) and shown["nodes"][0]["degree"] == 6


# --- the stand, scenarios 7 and 1: a tag changed only in the cloud ---

def test_a_tag_added_only_in_the_cloud_is_one_line_of_sets_and_one_click(kb):
    lab = cloud_crystal(kb)
    mine = [write(kb, note(f"Регламент {i}", tags=["старый"]), status="verified") for i in range(10)]
    clouds = [twin(kb, m, lab) for m in mine]
    for c in clouds:
        cloud_edit(kb, c, {"tags": ["старый", "новый"]})
    shown = store.summary(kb, lab)
    assert shown["counts"]["sets_only"] == 10 and shown["counts"]["newer"] == 0
    assert len(view.row_keys(kb, lab, "sets_only")) == 10 and view.row_keys(kb, lab, "newer") == []
    # «Обновить» no longer counts them; one «merge_sets» takes all ten
    assert actions.crystal_apply(kb, lab, {"action": "update", "stamp": shown["stamp"]}, agent=PERSON)["done"] == 0
    run = actions.crystal_apply(kb, lab, {"action": "merge_sets", "stamp": store.summary(kb, lab)["stamp"]},
                                agent=PERSON)
    assert run["done"] == 10
    assert all(sorted(head(kb, m)[2]["tags"]) == ["новый", "старый"] for m in mine)
    assert store.summary(kb, lab)["counts"]["sets_only"] == 0
    actions.undo(kb, {"changeset": run["changeset_id"]}, agent=PERSON)
    assert all(head(kb, m)[2]["tags"] == ["старый"] for m in mine)


def test_one_property_changed_on_both_sides_is_looked_at_not_taken_in_one_click(kb):
    """read-21 versions-0: tags added on both sides join without a question; one property with two new values has a
    place to choose, and «Объединить» of the whole line would only skip it."""
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", tags=["старый"]), status="verified")
    cloud = twin(kb, mine, lab)
    my_edit(kb, mine, {"tags": ["старый", "мой"]}, agent=PERSON)
    cloud_edit(kb, cloud, {"tags": ["старый", "новый"]})
    assert store.summary(kb, lab)["counts"]["sets_only"] == 1
    for places, row in ((0, "sets_only"), (1, "look"), (None, "look")):
        facts = SimpleNamespace(state=state.State(state.Kind.BOTH_CHANGED, places=places), unproven=False,
                                sets_only=True, base_key="k", own=SimpleNamespace(payload={"kind": "note"}))
        assert store.row_of(facts) == row


def test_a_tag_added_only_here_stays_mine_newer(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", tags=["старый"]), status="verified")
    twin(kb, mine, lab)
    my_edit(kb, mine, {"tags": ["старый", "мой"]}, agent=PERSON)
    assert store.summary(kb, lab)["counts"]["mine_newer"] == 1
    assert store.summary(kb, lab)["counts"]["sets_only"] == 0


def test_view_r6_two_cloud_versions_whose_own_row_fails_the_query_are_one_suggestion(kb):
    mine, first, second = two_clouds(kb, note("Насос ЦНС"))
    write(kb, {**head(kb, mine)[2], "label": {"ru": "Агрегат ЦНС"}, "summary_plain": {"ru": "Агрегат ЦНС"}},
          record_id=mine, agent=PERSON)
    shown = [s["ref"] for s in api.suggest(kb, q="насос")]
    assert len(shown) == 1 and shown[0] in (ref(first), ref(second))
    thoughts = [t["ref"] for t in api.thought_suggestions(kb, "насос")]
    assert len(thoughts) == 1 and thoughts[0] in (ref(first), ref(second))
