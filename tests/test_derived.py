"""Reversible split and named molecule membership (spec 2026-12-04-amemo-personal-memory-design, «Расщепление»,
«Молекула»; amemo/derived.py). Only manual, owner-initiated transactions: nothing here publishes machine output."""
import threading

import pytest

from amemo import crystals, db, derived, link_review, records
from amemo.records import Item
from conftest import app_connect

OWNER = "person:owner"
TEXT = "Проверить крепление. После испытания сравнить два покрытия."


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def note(kb, key, text, kind="fact", agent=OWNER, **extra):
    written = records.commit(kb, [Item("atom", {
        "ref": f"@{key}", "kind": kind, "key": key, "label": {"ru": key}, "body": {"ru": text}, "codes": [],
        **extra})], agent=agent)
    return written.refs[f"@{key}"]


def uid(ref):
    return ref.split(":", 1)[1]


def current(kb, ref):
    return kb.execute("SELECT n, payload, content_hash FROM atom_current WHERE atom_id = %s", (uid(ref),)).fetchone()


def status(kb, ref):
    return kb.execute("SELECT status FROM atom WHERE id = %s", (uid(ref),)).fetchone()[0]


def span(kb, ref, quote):
    text = link_review.revision_text(current(kb, ref)[1])
    start = text.index(quote)
    return {"start": start, "end": start + len(quote)}


def two_parts(kb, parent):
    return [span(kb, parent, "Проверить крепление."),
            {**span(kb, parent, "После испытания сравнить два покрытия."),
             "text": "После испытания крепления сравнить два покрытия."}]


def link(kb, rel, src, dst, agent=OWNER):
    return records.commit(kb, [], [{"rel": rel, "src": src, "dst": dst}], agent=agent).links[0]


def atoms(kb):
    return kb.execute("SELECT count(*) FROM atom").fetchone()[0]


@pytest.fixture
def parent(kb):
    return note(kb, "parent", TEXT, qualifiers=[{"label": {"ru": "только для фасада"}}])


# --- split ----------------------------------------------------------------------------------------------------

def test_split_keeps_all_parts_in_the_locked_parent_crystal(kb):
    home = crystals.create(kb, "Research", agent=OWNER)["id"]
    source = records.commit(kb, [Item("atom", {
        "kind": "note", "label": {"ru": "Исследование"}, "summary_plain": {"ru": TEXT}, "body": {"ru": TEXT},
    })], agent=OWNER, crystal=crystals.as_id(home)).revisions[0]
    parent = f"atm:{source.record_id}"
    split = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    ids = [uid(child["ref"]) for child in split["children"]]
    assert len(ids) == 2
    assert kb.execute("SELECT crystal::text FROM atom WHERE id=ANY(%s::uuid[])", (ids,)).fetchall() == [
        (str(home),), (str(home),)
    ]


def test_split_keeps_the_original_and_pins_each_child_to_its_span(kb, parent):
    before = current(kb, parent)
    preview = derived.split_preview(kb, parent, two_parts(kb, parent))
    assert atoms(kb) == 1                                  # the preview writes nothing
    assert [p["quote"] for p in preview["parts"]] == ["Проверить крепление.",
                                                      "После испытания сравнить два покрытия."]
    done = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=preview["revision"])
    assert current(kb, parent) == before                    # same id, text, qualifiers, revision: nothing written
    assert len(done["children"]) == 2
    for child, quote in zip(done["children"], ["Проверить крепление.", "После испытания сравнить два покрытия."]):
        n, payload, _ = current(kb, child["ref"])
        assert payload["derived_from"] == [parent]
        assert payload["qualifiers"] == before[1]["qualifiers"]
        assert child["quote"] == quote and child["revision"] == before[0]
    # no link is copied from the parent and none is made between the children
    assert kb.execute("SELECT count(*) FROM link").fetchone()[0] == 0


def test_a_part_may_be_a_formula(kb, parent):
    """«Формула» is in the schema of the crystal and in no pack."""
    first, second = two_parts(kb, parent)
    split = derived.split_apply(kb, parent, [{**first, "kind": "formula"}, second], agent=OWNER, revision=1)
    assert [current(kb, child["ref"])[1]["kind"] for child in split["children"]] == ["formula", "fact"]


def test_split_preserves_parent_author_and_marks_children_as_owner_work(kb, parent):
    done = derived.split_apply(kb, parent, two_parts(kb, parent), agent="person:other", revision=1)
    for child in done["children"]:
        agent = kb.execute("SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                           "WHERE r.atom_id = %s AND r.n = 1", (uid(child["ref"]),)).fetchone()[0]
        assert agent == "person:other"
    parent_author = kb.execute("SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                               "WHERE r.atom_id = %s", (uid(parent),)).fetchall()
    assert parent_author == [(OWNER,)]                      # still one revision, by the owner


def test_shared_condition_goes_into_the_child_text_and_span_stays_exact(kb, parent):
    done = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    second = current(kb, done["children"][1]["ref"])[1]
    assert second["body"] == {"ru": "После испытания крепления сравнить два покрытия."}
    row = kb.execute("SELECT quote, span_start, span_end FROM derived_part WHERE atom_id = %s",
                     (uid(done["children"][1]["ref"]),)).fetchone()
    text = link_review.revision_text(current(kb, parent)[1])
    assert row[0] == text[row[1]:row[2]] == "После испытания сравнить два покрытия."


@pytest.mark.parametrize("parts, code", [
    ([{"start": 0, "end": 3}], "bad_parts"),
    ([{"start": 5, "end": 2}, {"start": 0, "end": 3}], "bad_span"),
    ([{"start": 0, "end": 3}, {"start": 0, "end": 3}], "duplicate_part"),
    ([{"start": 0, "end": 10_000}, {"start": 0, "end": 3}], "bad_span"),
])
def test_bad_parts_are_refused_before_any_write(kb, parent, parts, code):
    with pytest.raises(derived.Invalid) as e:
        derived.split_apply(kb, parent, parts, agent=OWNER, revision=1)
    assert e.value.code == code
    assert atoms(kb) == 1


def test_the_whole_parent_is_not_a_part(kb, parent):
    text = link_review.revision_text(current(kb, parent)[1])
    with pytest.raises(derived.Invalid) as e:
        derived.split_preview(kb, parent, [{"start": 0, "end": 5, "text": text}, span(kb, parent, "Проверить")])
    assert e.value.code == "same_as_parent"


def test_a_model_cannot_publish_a_split_or_a_molecule(kb, parent):
    with pytest.raises(derived.Denied):
        derived.split_apply(kb, parent, two_parts(kb, parent), agent="model:claude", revision=1)
    with pytest.raises(derived.Denied):
        derived.molecule_create(kb, agent="model:claude", name="x", rationale="y", members=[parent, parent])
    assert atoms(kb) == 1


def test_failure_in_the_middle_publishes_no_part_of_the_group(kb, parent, monkeypatch):
    real = kb.execute
    calls = {"n": 0}

    class Boom(Exception):
        pass

    def failing(sql, *args, **kwargs):
        if isinstance(sql, str) and sql.startswith("INSERT INTO derived_part"):
            calls["n"] += 1
            if calls["n"] == 2:
                raise Boom("disk full")
        return real(sql, *args, **kwargs)

    monkeypatch.setattr(kb, "execute", failing)
    with pytest.raises(Boom):
        derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    monkeypatch.undo()
    assert atoms(kb) == 1
    assert kb.execute("SELECT count(*) FROM derived_op").fetchone()[0] == 0
    assert kb.execute("SELECT count(*) FROM changeset").fetchone()[0] == 1
    # the owner can simply confirm again
    assert len(derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)["children"]) == 2


def test_a_stale_preview_does_not_overwrite_the_newer_revision(kb, parent):
    payload = current(kb, parent)[1]
    payload["body"] = {"ru": TEXT + " Заказать винты."}
    records.commit(kb, [Item("atom", payload, record_id=uid(parent))], agent=OWNER)
    with pytest.raises(derived.Conflict) as e:
        derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    assert e.value.code == "stale_revision" and e.value.detail["current"] == 2
    assert atoms(kb) == 1
    assert derived.split_preview(kb, parent, two_parts(kb, parent), revision=1)["warnings"] == [
        {"code": "stale_revision", "current": 2}]


def test_retry_with_the_same_key_replays_and_another_body_is_refused(kb, parent):
    first = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1, client_key="split-0001")
    again = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1, client_key="split-0001")
    assert again["replayed"] and again["op_id"] == first["op_id"] and again["children"] == first["children"]
    other = [span(kb, parent, "Проверить крепление."), span(kb, parent, "сравнить два покрытия.")]
    with pytest.raises(derived.Conflict) as e:
        derived.split_apply(kb, parent, other, agent=OWNER, revision=1, client_key="split-0001")
    assert e.value.code == "client_key_reused"
    assert atoms(kb) == 3


def test_a_second_split_of_the_same_revision_adds_no_children(kb, parent):
    first = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    with pytest.raises(derived.Conflict) as e:
        derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    assert e.value.code == "already_split" and e.value.detail["op_id"] == first["op_id"]
    assert atoms(kb) == 3


def test_concurrent_confirmations_create_one_group(kb, parent, dsn):
    results, barrier = [], threading.Barrier(2)

    def click(key):
        with app_connect(dsn, autocommit=True) as conn:
            barrier.wait()
            try:
                results.append(derived.split_apply(conn, parent, two_parts(kb, parent), agent=OWNER, revision=1,
                                                   client_key=key))
            except derived.Conflict as e:
                results.append(e.code)

    threads = [threading.Thread(target=click, args=(k,)) for k in ("click-aaaa", "click-bbbb")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(r if isinstance(r, str) else "ok" for r in results) == ["already_split", "ok"]
    assert atoms(kb) == 3
    assert kb.execute("SELECT count(*) FROM derived_op").fetchone()[0] == 1


def test_undo_removes_children_from_the_active_graph_and_reports_what_outlives_it(kb, parent):
    done = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    first, second = (c["ref"] for c in done["children"])
    # a later manual edit of one child, an external link and a molecule that names it
    payload = current(kb, first)[1]
    payload["body"] = {"ru": "Проверить крепление на объекте."}
    records.commit(kb, [Item("atom", payload, record_id=uid(first))], agent=OWNER)
    other = note(kb, "other", "Крепление держит.")
    link_id = link(kb, "answers", other, first)
    group = derived.molecule_create(kb, agent=OWNER, name="Крепление", rationale="вопрос и ответ",
                                    members=[first, other])

    undo = derived.split_undo(kb, done["op_id"], agent=OWNER)
    assert undo["children"] == sorted([first, second], key=uid)
    assert undo["modified"] == [{"ref": first, "revision": 2, "changed_by": [OWNER]}]
    assert undo["external_links"] == [{"link_id": str(link_id), "rel": "answers", "child": first, "other": other}]
    assert undo["molecules"] == [{"molecule_id": group["id"], "child": first}]
    assert status(kb, first) == status(kb, second) == "deprecated"
    assert status(kb, parent) == "draft" and current(kb, parent)[0] == 1
    # addresses and history stay: the child still resolves, with both revisions
    assert current(kb, first)[1]["body"] == {"ru": "Проверить крепление на объекте."}
    assert kb.execute("SELECT count(*) FROM link WHERE id = %s AND retired_at IS NULL", (link_id,)).fetchone()[0] == 1
    view = derived.splits(kb, parent)["as_parent"][0]
    assert view["state"] == "undone" and {c["ref"] for c in view["children"]} == {first, second}
    assert derived.splits(kb, first)["as_child"]["state"] == "undone"

    again = derived.split_undo(kb, done["op_id"], agent=OWNER)
    assert again["replayed"] and again["changeset_id"] == undo["changeset_id"]


def test_after_undo_the_same_revision_can_be_split_again_with_new_children(kb, parent):
    done = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1, client_key="split-0002")
    derived.split_undo(kb, done["op_id"], agent=OWNER)
    retried = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1, client_key="split-0002")
    assert retried["replayed"] and retried["state"] == "undone"          # an old retry does not resurrect it
    fresh = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    assert {c["ref"] for c in fresh["children"]}.isdisjoint({c["ref"] for c in done["children"]})
    assert [op["state"] for op in derived.splits(kb, parent)["as_parent"]] == ["undone", "applied"]


def test_editing_the_parent_marks_children_stale(kb, parent):
    done = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    payload = current(kb, parent)[1]
    payload["body"] = {"ru": "Проверить крепление."}
    records.commit(kb, [Item("atom", payload, record_id=uid(parent))], agent=OWNER)
    child = derived.splits(kb, done["children"][0]["ref"])["as_child"]
    assert child["stale"] and child["revision"] == 1 and child["state"] == "applied"


# --- molecules ------------------------------------------------------------------------------------------------

@pytest.fixture
def trio(kb):
    q = note(kb, "q", "Как найти место в книге?", kind="question")
    o = note(kb, "o", "Два слова на закладке помогли.")
    d = note(kb, "d", "Буду оставлять два слова.", kind="decision")
    link(kb, "answers", o, q)
    link(kb, "depends_on", d, o)
    return q, o, d


def test_molecule_groups_connected_atoms_without_writing_links(kb, trio):
    links_before = kb.execute("SELECT count(*) FROM link").fetchone()[0]
    group = derived.molecule_create(kb, agent=OWNER, name="Закладка", rationale="вопрос, опыт и решение",
                                    members=list(trio), client_key="mol-00001")
    assert group["version"] == 1 and sorted(group["members"]) == sorted(trio)
    assert kb.execute("SELECT count(*) FROM link").fetchone()[0] == links_before      # no all-to-all edges
    assert [h["action"] for h in group["history"]] == ["create"]
    replay = derived.molecule_create(kb, agent=OWNER, name="Закладка", rationale="вопрос, опыт и решение",
                                     members=list(reversed(trio)), client_key="mol-00001")
    assert replay["replayed"] and replay["id"] == group["id"]


def test_unconnected_atoms_are_not_a_molecule(kb, trio):
    lone = note(kb, "lone", "Ключ от мастерской.")
    with pytest.raises(derived.Conflict) as e:
        derived.molecule_create(kb, agent=OWNER, name="x", rationale="общий термин", members=[trio[0], lone])
    assert e.value.code == "not_connected" and e.value.detail["unconnected"] == [lone]
    assert kb.execute("SELECT count(*) FROM molecule").fetchone()[0] == 0


def test_one_atom_may_belong_to_several_molecules(kb, trio):
    q, o, d = trio
    a = derived.molecule_create(kb, agent=OWNER, name="Вопрос и ответ", rationale="ответ", members=[q, o])
    b = derived.molecule_create(kb, agent=OWNER, name="Опыт и решение", rationale="решение", members=[o, d])
    assert [m["id"] for m in derived.molecules_of(kb, o)] == sorted([a["id"], b["id"]],
                                                                     key=lambda i: {a["id"]: a["name"],
                                                                                    b["id"]: b["name"]}[i])
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 3                  # no copies


def test_split_children_count_as_connected_through_provenance(kb, parent):
    done = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    group = derived.molecule_create(kb, agent=OWNER, name="Испытание", rationale="части одной записи",
                                    members=[parent, *(c["ref"] for c in done["children"])])
    assert len(group["members"]) == 3


def test_membership_changes_are_versioned_with_history(kb, trio):
    q, o, d = trio
    group = derived.molecule_create(kb, agent=OWNER, name="Закладка", rationale="вопрос и опыт", members=[q, o])
    added = derived.molecule_add(kb, group["id"], d, agent=OWNER, version=1, reason="решение по опыту")
    with pytest.raises(derived.Conflict) as e:
        derived.molecule_add(kb, group["id"], d, agent=OWNER, version=1, reason="stale tab")
    assert e.value.code == "version_conflict" and e.value.detail["current"] == 2
    with pytest.raises(derived.Conflict) as e:
        derived.molecule_remove(kb, group["id"], o, agent=OWNER, version=2, reason="лишний")
    assert e.value.code == "not_connected"                   # q and d are linked only through o
    removed = derived.molecule_remove(kb, group["id"], d, agent=OWNER, version=2, reason="отдельная тема")
    renamed = derived.molecule_update(kb, group["id"], agent=OWNER, version=3, name="Закладка в книге")
    dissolved = derived.molecule_dissolve(kb, group["id"], agent=OWNER, version=4, reason="больше не нужна")
    assert derived.molecules_of(kb, q) == []
    restored = derived.molecule_restore(kb, group["id"], agent=OWNER, version=5, reason="вернул")
    assert sorted(added["members"]) == sorted(trio) and sorted(removed["members"]) == sorted([q, o])
    assert renamed["name"] == "Закладка в книге" and dissolved["state"] == "dissolved"
    assert restored["state"] == "active" and restored["version"] == 6
    assert [h["action"] for h in restored["history"]] == ["create", "add", "remove", "update", "dissolve", "restore"]
    assert restored["history"][3]["detail"]["name"] == {"before": "Закладка", "after": "Закладка в книге"}
    assert len({h["changeset_id"] for h in restored["history"]}) == 6


def test_restore_refuses_when_members_are_no_longer_active(kb, trio):
    q, o, _ = trio
    group = derived.molecule_create(kb, agent=OWNER, name="Закладка", rationale="вопрос и опыт", members=[q, o])
    derived.molecule_dissolve(kb, group["id"], agent=OWNER, version=1, reason="пауза")
    records.set_status(kb, "atom", uid(o), "deprecated", agent=OWNER)
    with pytest.raises(derived.Conflict) as e:
        derived.molecule_restore(kb, group["id"], agent=OWNER, version=2, reason="вернуть")
    assert e.value.code == "member_inactive"
    assert derived.molecule(kb, group["id"])["state"] == "dissolved"


def test_concurrent_membership_edits_on_one_version_apply_once(kb, trio, dsn):
    q, o, d = trio
    group = derived.molecule_create(kb, agent=OWNER, name="Закладка", rationale="вопрос и опыт", members=[q, o])
    results, barrier = [], threading.Barrier(2)

    def edit(name):
        with app_connect(dsn, autocommit=True) as conn:
            barrier.wait()
            try:
                derived.molecule_update(conn, group["id"], agent=OWNER, version=1, name=name)
                results.append("ok")
            except derived.Conflict as e:
                results.append(e.code)

    threads = [threading.Thread(target=edit, args=(n,)) for n in ("A", "B")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["ok", "version_conflict"]
    assert derived.molecule(kb, group["id"])["version"] == 2


# --- children valid by construction (QA: a child without summary_plain failed the ordinary edit) ----------------

def write_check(kb, ref):
    """The level-1 check an ordinary edit of the record's shown payload goes through (has_label, has_source…)."""
    from amemo import api
    from amemo.check import Proposal, level1
    from amemo.check.report import Report

    shown = api.record(kb, ref)
    report = Report()
    level1.check(kb, [Proposal("atom", shown["payload"], uid(ref))], [], report, agent=OWNER)
    return shown, [(i.code, i.where) for i in report.issues if i.severity == "violation"]


QUALIFIER = {"property": "what_found", "value_text": "только для фасада"}


def test_manual_children_pass_the_ordinary_write_check_with_the_exact_fragment(kb):
    parent = note(kb, "valid-parent", TEXT, qualifiers=[QUALIFIER])
    done = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    for child, quote in zip(done["children"], ["Проверить крепление.", "После испытания сравнить два покрытия."]):
        shown, issues = write_check(kb, child["ref"])
        assert issues == []
        assert shown["payload"]["summary_plain"] == {"ru": quote} and shown["payload"]["basis"] == "author"


def test_child_summary_keeps_exact_code_points_language_and_sources(kb):
    from amemo import verbatim

    decomposed = "Café opens at nine."                     # «e» + U+0301: not NFC, read back exactly
    text = f"{decomposed} The roof leaks after rain."
    parent = note(kb, "en-parent", text, qualifiers=[QUALIFIER])
    payload = current(kb, parent)[1]
    payload["body"] = {"en": text}
    del payload["label"]
    payload["label"] = {"en": "en-parent"}
    records.commit(kb, [Item("atom", payload, record_id=uid(parent))], agent=OWNER)
    full = link_review.revision_text(verbatim.overlay(
        kb, "atom", kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (uid(parent),)).fetchone()[0],
        current(kb, parent)[1]))
    a, b = full.index(decomposed), full.index("The roof leaks after rain.")
    done = derived.split_apply(kb, parent, [{"start": a, "end": a + len(decomposed)},
                                            {"start": b, "end": b + len("The roof leaks after rain.")}],
                               agent=OWNER, revision=2)
    shown, issues = write_check(kb, done["children"][0]["ref"])
    assert issues == []
    assert shown["payload"]["summary_plain"] == {"en": decomposed}                # exact, not the NFC form
    assert shown["payload"]["qualifiers"] == [QUALIFIER]
    assert set(shown["payload"]["label"]) == set(shown["payload"]["body"]) == {"en"}


def test_reviewed_children_pass_the_ordinary_write_check(kb, parent):
    child = derived._child_payload(parent, current(kb, parent)[1],
                                   {"kind": "fact", "text": "Проверить крепление.", "quote": "Проверить крепление."},
                                   "ru")
    assert child["summary_plain"] == {"ru": "Проверить крепление."} and child["basis"] == "author"
    sourced = derived._child_payload(parent, {**current(kb, parent)[1], "basis": "assumed"},
                                     {"kind": "fact", "text": "x y", "quote": " x y "}, "ru")
    assert sourced["basis"] == "assumed" and sourced["summary_plain"] == {"ru": "x y"}


def test_ordinary_child_edit_survives_undo_and_keeps_its_address(kb, parent):
    from amemo import api

    done = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    child = done["children"][0]["ref"]
    shown, _ = write_check(kb, child)
    edited = {**shown["payload"], "body": {"ru": "Проверить крепление на объекте."}}
    records.commit(kb, [Item("atom", edited, record_id=uid(child))], agent=OWNER)
    undo = derived.split_undo(kb, done["op_id"], agent=OWNER)
    assert undo["modified"] == [{"ref": child, "revision": 2, "changed_by": [OWNER]}]
    after = api.record(kb, child)
    assert after["status"] == "deprecated" and after["payload"]["body"] == {"ru": "Проверить крепление на объекте."}
    assert after["payload"]["summary_plain"] == {"ru": "Проверить крепление."}


def test_a_tag_rename_does_not_make_a_split_text_new(kb):
    """derived.applied_split looks through the rename revision: the text it relabels is already split."""
    from amemo import tags
    parent = note(kb, "parent", TEXT, tags=["t"])
    first = derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=1)
    tags.rename(kb, "t", "u", agent=OWNER)
    n = current(kb, parent)[0]
    assert n == 2
    with pytest.raises(derived.Conflict) as e:
        derived.split_apply(kb, parent, two_parts(kb, parent), agent=OWNER, revision=n)
    assert e.value.code == "already_split" and e.value.detail["op_id"] == first["op_id"]
    # the parts still say that their source is the same (review T7)
    assert derived.splits(kb, first["children"][0]["ref"])["as_child"]["stale"] is False
    assert derived.splits(kb, parent)["as_parent"][0]["stale"] is False
