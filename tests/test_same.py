"""One record in several crystals (net-2; spec «Кристаллы», «Один атом в нескольких кристаллах»): two cloud rows of
one record are one row in lists, search and folder counts while their texts are equal; a server's word moves only its
own row; «Одна запись» and «Разные записи» are the person's and are remembered."""
import hashlib
import uuid

import pytest

from amemo import api, db, folders, review
from amemo.ids import uuid7
from amemo.sync_docs import SyncError, _check_unit
from amemo.versions import family
from amemo.versions.errors import VersionError
from check_support import CHECK_PACK
from versions_support import cloud_crystal, cloud_edit, write

PERSON = "person:ann"


# --- the mark: no database ---

def test_the_mark_is_the_hash_of_the_shared_id_and_never_the_id():
    common = uuid.UUID("0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b")
    m = family.mark(common)
    assert m == hashlib.sha256(b"amem.same/1\n" + common.bytes).hexdigest()
    assert len(m) == 64 and str(common).replace("-", "") not in m


@pytest.mark.parametrize("bad", [[], ["x" * 64], ["A" * 64], [family.mark(uuid7())] * 9, "a" * 64, [1]])
def test_a_field_same_of_a_wrong_form_is_refused(bad):
    with pytest.raises(VersionError):
        family.valid_marks(bad)


def test_a_push_unit_takes_same_only_with_a_new_record():
    rec = {"id": str(uuid7()), "revision": str(uuid7()), "n": 1, "payload": {"kind": "note"},
           "same": [family.mark(uuid7())]}
    unit = _check_unit({"id": str(uuid7()), "records": [rec]})
    assert unit["records"][0]["same"] == rec["same"]
    with pytest.raises(SyncError):
        _check_unit({"id": str(uuid7()), "records": [{**rec, "n": 2, "base": 1}]})
    with pytest.raises(SyncError):
        _check_unit({"id": str(uuid7()), "records": [{**rec, "same": ["no"]}]})


# --- the fold: a database ---

@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def note(text: str, **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author", **extra}


def row(kb, crystal, body, common: uuid.UUID | None = None, *, same=None) -> uuid.UUID:
    """A row of a cloud crystal as the exchange leaves it: origin is the server id when the id is taken here."""
    rid = write(kb, body, crystal=crystal, agent="model:server", status="verified")
    if common is not None and common != rid:
        kb.execute("UPDATE atom SET origin = %s WHERE id = %s", (common, rid))
    if same is not None:
        kb.execute("UPDATE atom SET same = %s WHERE id = %s", (same, rid))
    return rid


def listed(kb, **kw) -> list[str]:
    return [i["ref"] for i in api.record_list(kb, **kw)["items"]]


def test_one_bundle_on_two_servers_is_one_row_in_either_order(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    common = uuid7()
    ra = row(kb, a, note("Насос"), common)
    rb = row(kb, b, note("Насос"), common)
    family.settle(kb, [rb])
    first = listed(kb)
    assert len(first) == 1 and api.record_list(kb)["total"] == 1
    family.settle(kb, [ra])                                  # the other order changes nothing
    assert listed(kb) == first


def test_texts_that_part_show_both_rows_and_meet_again(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    common = uuid7()
    ra = row(kb, a, note("Насос"), common)
    rb = row(kb, b, note("Насос"), common)
    family.settle(kb, [ra, rb])
    cloud_edit(kb, rb, {"summary_plain": {"ru": "Насос другой"}})
    family.settle(kb, [rb])
    assert sorted(listed(kb)) == sorted([f"atm:{ra}", f"atm:{rb}"])
    cloud_edit(kb, rb, {"summary_plain": {"ru": "Насос"}})
    family.settle(kb, [rb])
    assert len(listed(kb)) == 1


def marks(kb, items) -> dict[str, tuple[str, str]]:
    """The row → (the crystal its mark names, the state): what the list and the search answer with the rows."""
    return {i["ref"]: (i["other_version"]["crystal"]["name"], i["other_version"]["state"]) for i in items
            if i.get("other_version")}


def test_rows_of_one_record_with_different_texts_name_the_other_crystal(kb, monkeypatch):
    # «Есть и в кристалле «b»» at both rows; «В кристалле «b» другой текст» at the one row after «Одна запись»
    from amemo import visibility
    from amemo.versions import view
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    common = uuid7()
    ra = row(kb, a, note("Насос"), common)
    rb = row(kb, b, note("Насос"), common)
    alone = row(kb, a, note("Насос сам по себе"))
    family.settle(kb, [ra, rb])
    assert marks(kb, api.record_list(kb)["items"]) == {}                     # equal texts: one row and no mark
    cloud_edit(kb, rb, {"summary_plain": {"ru": "Насос другой"}})
    family.settle(kb, [rb])
    both = {f"atm:{ra}": ("b", "also"), f"atm:{rb}": ("a", "also")}
    assert marks(kb, api.record_list(kb)["items"]) == both
    assert marks(kb, api.record_list(kb, crystal=str(b))["items"]) == {f"atm:{rb}": ("a", "also")}
    assert marks(kb, api.search(kb, "насос", agent=PERSON, limit=20)["items"]) == both
    with visibility.using([a]):                                              # a call that may not read b learns nothing
        assert view.other_versions(kb, [f"atm:{ra}"]) == {}
    asked, plain = [], kb.execute
    with monkeypatch.context() as watched:
        watched.setattr(kb, "execute", lambda q, *args, **kw: (asked.append(str(q)), plain(q, *args, **kw))[1])
        assert len(view.other_versions(kb, [f"atm:{ra}", f"atm:{rb}", f"atm:{alone}"])) == 2
    assert sum("FROM atom_family" in q for q in asked) == 1                  # one query for the rows of a page
    family.one(kb, ra, rb)
    listed_now = api.record_list(kb)["items"]
    assert marks(kb, listed_now) == {f"atm:{ra}": ("b", "other_text")} and len(listed_now) == 2
    family.different(kb, ra, rb)
    assert marks(kb, api.record_list(kb)["items"]) == {}                     # «Разные записи»: two records


def test_a_false_claim_does_not_hide_the_text_of_another_crystal(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    ra = row(kb, a, note("Правильный текст"))
    rb = row(kb, b, note("Чужой текст"), same=[family.mark(ra)])
    family.settle(kb, [rb])
    assert sorted(listed(kb)) == sorted([f"atm:{ra}", f"atm:{rb}"])
    # a claim naming two records of one crystal, or counter claims, fold nothing either
    rc = row(kb, b, note("Правильный текст"), same=[family.mark(ra)])
    kb.execute("UPDATE atom SET same = %s WHERE id = %s", ([family.mark(rc)], ra))
    family.settle(kb, [rc, ra])
    assert f"atm:{ra}" in listed(kb) and f"atm:{rc}" in listed(kb)


def test_a_named_record_with_the_same_text_is_one_row(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    ra = row(kb, a, note("Отметка"))
    rb = row(kb, b, note("Отметка"), same=[family.mark(ra)])
    family.settle(kb, [rb])
    assert listed(kb) == [f"atm:{ra}"]


def test_different_records_is_remembered_after_the_copy_goes_and_comes_back(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    common = uuid7()
    ra = row(kb, a, note("Насос"), common)
    rb = row(kb, b, note("Насос"), common)
    family.settle(kb, [ra, rb])
    family.different(kb, ra, rb)
    assert len(listed(kb)) == 2
    rb2 = row(kb, b, note("Насос"), uuid7())                 # an unrelated row does not disturb the answer
    family.settle(kb, [rb2])
    assert kb.execute("SELECT count(*) FROM atom_family WHERE apart IS NOT NULL").fetchone()[0] == 1
    assert len(listed(kb)) == 3


def test_one_record_folds_different_texts_and_an_edit_does_not_unfold(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    ra = row(kb, a, note("Первый"))
    rb = row(kb, b, note("Второй"))
    family.one(kb, ra, rb)
    assert listed(kb) == [f"atm:{ra}"]
    cloud_edit(kb, rb, {"summary_plain": {"ru": "Второй, правка"}})
    family.settle(kb, [rb])
    assert listed(kb) == [f"atm:{ra}"]
    members = family.members(kb, ra)
    assert members[0]["record"] == f"atm:{rb}" and not members[0]["same"] and members[0]["folded"]


def test_folder_counter_list_length_and_search_agree_on_random_pairs(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    for i in range(6):
        common = uuid7()
        row(kb, a, note(f"Кронштейн {i}"), common)
        row(kb, b, note(f"Кронштейн {i}" + (" иной" if i % 3 == 0 else "")), common)
    kb.execute("UPDATE atom SET folder = 'Склад' WHERE crystal = ANY(%s)", ([a, b],))
    family.settle(kb, None)
    page = api.record_list(kb, folder="Склад")
    count = {f["path"]: f["count"] for f in folders.tree(kb)["folders"]}["Склад"]
    hits = api.search(kb, "кронштейн", agent=PERSON, limit=50)["items"]
    assert page["total"] == len(page["items"]) == count == len(hits) == 8


def test_python_heads_and_the_sql_fold_say_the_same(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    common = uuid7()
    ra = row(kb, a, note("Одно"), common)
    rb = row(kb, b, note("Одно"), common)
    family.settle(kb, [ra, rb])
    from amemo.versions import view
    shown = {r[0] for r in kb.execute(f"SELECT a.id FROM atom a WHERE a.id = ANY(%s) AND {view.folded_sql('a')}",
                                      ([ra, rb],))}
    assert shown == {ra, rb} - set(family.heads(kb, [ra, rb]))


def test_two_marked_rows_of_one_crystal_settle_again_without_breaking_the_slot(kb):
    # network-0: a later settle of one of them sees the other, folded row under the same record
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    h = row(kb, a, note("Отметка"))
    u1 = row(kb, b, note("Отметка"), same=[family.mark(h)])
    u2 = row(kb, b, note("Отметка"), same=[family.mark(h)])
    family.settle(kb, [u1, u2])
    family.settle(kb, [u2])
    assert kb.execute("SELECT count(*) FROM atom_family WHERE folded_at IS NOT NULL").fetchone()[0] == 1
    assert sorted(listed(kb)) == sorted([f"atm:{h}", f"atm:{u2}"])


def test_a_circle_of_four_family_rows_keeps_one_row_shown(kb):
    # network-1: the circle X -> Y -> Z -> H -> X is seen although the rows loaded first do not close it
    c, a, d = cloud_crystal(kb, "c"), cloud_crystal(kb, "a"), cloud_crystal(kb, "d")
    x, z, h, y = (row(kb, cr, note("Круг")) for cr in (c, c, a, d))
    cr_of = {x: c, z: c, h: a, y: d}

    def link(tail, head, found):
        kb.execute("INSERT INTO atom_family (id, crystal, wire, atom, head_crystal, head_wire, head, found) "
                   "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                   (uuid7(), cr_of[tail], tail, tail, cr_of[head], head, head, found))
    link(z, h, "same")
    link(y, z, "same")
    link(x, y, "same")
    link(h, x, "id")
    family._fold(kb, {y, z})
    family._fold(kb, {x, h})
    assert kb.execute("SELECT count(*) FROM atom_family WHERE folded_at IS NULL").fetchone()[0] == 1
    assert len(set(listed(kb)) & {f"atm:{r}" for r in (x, y, z, h)}) == 1
    assert api.record_counts(kb, by="kind")["kind"]["items"] == [{"id": "note", "n": 1}]


def test_a_mark_with_another_text_does_not_lend_its_links_to_the_named_record(kb):
    # network-2: an unfolded family row is not «one record»: the links of U are not read as links of H
    from amemo.versions import view
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    h = row(kb, a, note("Правильный текст"))
    u = row(kb, b, note("Чужой текст"), same=[family.mark(h)])
    family.settle(kb, [u])
    assert kb.execute("SELECT count(*) FROM atom_family WHERE folded_at IS NULL").fetchone()[0] == 1
    assert view.versions_of(kb, [h]) == {}
    others = view._same_record_select(f"'{h}'::uuid")
    assert kb.execute(f"SELECT count(*) FROM ({others}) x").fetchone()[0] == 0


def test_a_retired_own_version_leaves_one_of_its_two_cloud_rows_shown(kb):
    # network-4: the family rule and the sibling rule no longer hide one cloud row each
    from versions_support import twin
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    mine = write(kb, note("Насос"), status="verified")
    t = twin(kb, mine, b)
    h = twin(kb, mine, a)                                   # came later: the greater id
    kb.execute("INSERT INTO atom_family (id, crystal, wire, atom, head_crystal, head_wire, head, found) "
               "VALUES (%s, %s, %s, %s, %s, %s, %s, 'id')", (uuid7(), b, mine, t, a, mine, h))
    family._fold(kb, {t, h})
    assert family.heads(kb, [t, h]) == {t: h}
    kb.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (mine,))
    shown = set(listed(kb)) & {f"atm:{t}", f"atm:{h}"}
    assert len(shown) == 1
    from amemo.versions import view
    assert len({t, h} - set(view.stepping_back(kb, [t, h]))) == 1


def test_a_marked_copy_that_came_first_joins_the_named_record_when_it_arrives(kb):
    # network-6: the crystal of the copy connected before the crystal of the original
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    common = uuid7()
    u = row(kb, b, note("Отметка"), same=[family.mark(common)])
    family.settle(kb, [u])
    h = row(kb, a, note("Отметка"), common)
    family.settle(kb, [h])
    assert len(set(listed(kb)) & {f"atm:{u}", f"atm:{h}"}) == 1
