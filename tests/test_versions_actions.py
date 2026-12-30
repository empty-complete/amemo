"""Versions of one record: pairs, actions and the joined view on a real database (plan part 3; the check, sections
«rights» and «scenarios»). Safety first: no own text is ever lost, changed or sent without a click."""
import uuid

import pytest
from psycopg.types.json import Jsonb

from amemo import db, folders, records, review, visibility
from amemo.ids import uuid7
from amemo.service import access, http_versions
from amemo.versions import actions, store, view
from amemo.versions.errors import VersionError
from amemo.versions.state import Kind
from check_support import CHECK_PACK
from versions_support import cloud_crystal, cloud_edit, head, my_edit, snapshot, twin, write

PERSON = "person:ann"
V = "/v1"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def note(text: str, **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author", **extra}


def mine_and_twin(kb, text="Порядок обхода", *, status="verified", **extra):
    lab = cloud_crystal(kb)
    mine = write(kb, note(text, **extra), status=status)
    cloud = twin(kb, mine, lab)
    return lab, mine, cloud


def ref(record_id) -> str:
    return f"atm:{record_id}"


# --- safety: nothing changes without a click ---

def test_exchange_alone_never_adds_a_revision_to_my_row(kb):
    """Another member's edits arrive; reading the versions, the summary and the marks writes nothing into my row."""
    lab, mine, cloud = mine_and_twin(kb)
    before = snapshot(kb, mine)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Порядок обхода, второй вариант"}})
    shown = view.record_versions(kb, mine, agent=PERSON)
    assert shown["other"]["state"] == "newer" and shown["can"]["update"] is True
    assert view.other_versions(kb, [ref(mine)])[ref(mine)]["state"] == "newer"
    assert store.summary(kb, lab)["counts"]["newer"] == 1
    view.graph(kb, ref(mine), agent=PERSON)
    assert snapshot(kb, mine) == before


def test_planted_record_with_my_id_never_enters_bulk_update(kb):
    """A cloud row that names my id but shares no revision with me is «apart, no common history»: a bulk update
    never takes it, and my row stays byte for byte."""
    lab = cloud_crystal(kb)
    mine = write(kb, note("Мой регламент"), status="verified")
    planted = twin(kb, mine, lab, note("Чужой текст под моим id"), pair=False)
    store.discover(kb, crystal=lab)
    before = snapshot(kb, mine)
    (f,) = store.record_facts(kb, mine)
    assert f.cloud.atom == planted and f.base_key is None and store.row_of(f) != "newer"
    run = actions.crystal_apply(kb, lab, {"action": "update", "stamp": store.summary(kb, lab)["stamp"]}, agent=PERSON)
    assert run["done"] == 0
    assert snapshot(kb, mine) == before


def test_versions_actions_refuse_agent_token_and_cloud(kb):
    """Only the person acts: a model, an agent and a cloud chat are refused by the library itself, and every
    action route is off on a team server (person-only locally)."""
    lab, mine, cloud = mine_and_twin(kb)
    rev = cloud_edit(kb, cloud, {"summary_plain": {"ru": "другое"}})
    before = snapshot(kb, mine)
    for agent in ("model:claude", "model:cloud-claude", "model:catalyst", "agent:x"):
        for call in (lambda a: actions.take(kb, ref(mine), {"revision": str(rev), "head": str(head(kb, mine)[0])},
                                            agent=a),
                     lambda a: actions.keep(kb, ref(mine), {"with": str(rev)}, agent=a),
                     lambda a: actions.merge(kb, ref(mine), {"with": str(rev), "heads": {}}, agent=a),
                     lambda a: actions.undo(kb, {"answer": str(uuid7())}, agent=a),
                     lambda a: actions.crystal_apply(kb, lab, {"action": "update", "stamp": "t:x"}, agent=a)):
            with pytest.raises(VersionError) as e:
                call(agent)
            assert e.value.code == "person_required"
    assert snapshot(kb, mine) == before
    writes = [("POST", r.path) for r in http_versions.ROUTES if "POST" in r.methods and "/proposals/" not in r.path
              and "/draft/" not in r.path]
    assert len(writes) == 11
    assert all(access.HTTP[key].role == access.OFF for key in writes), writes


# --- one record: update, merge, keep ---

def test_update_keeps_private_visibility_and_folder(kb):
    """«Обновить мою»: the cloud text comes in; my private mark, key and folder stay; the revision names both
    parents; the status is the lower of the two."""
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", scope={"visibility": "private"}), status="verified")
    folders.create(kb, "Работа", agent=PERSON)
    folders.move(kb, ref(mine), "Работа", agent=PERSON)
    cloud = twin(kb, mine, lab, note("Регламент", scope={}), status="needs_review")    # equal by the version key
    old = head(kb, mine)[0]
    rev = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Регламент, новая редакция"}}, status="needs_review")
    done = actions.take(kb, ref(mine), {"revision": str(rev), "head": str(old)}, agent=PERSON)
    _, n, payload, status = head(kb, mine)
    assert payload["summary_plain"] == {"ru": "Регламент, новая редакция"}
    assert payload["scope"]["visibility"] == "private"
    assert kb.execute("SELECT folder FROM atom WHERE id = %s", (mine,)).fetchone()[0] == "Работа"
    assert status == "needs_review" and done["status"] == "needs_review"
    wire = kb.execute("SELECT coalesce(origin, id) FROM atom_revision WHERE id = %s", (rev,)).fetchone()[0]
    parents = kb.execute("SELECT parents FROM atom_revision WHERE id = %s", (done["revision_id"],)).fetchone()[0]
    assert parents == [old, wire]
    shown = view.record_versions(kb, mine, agent=PERSON)
    assert not shown or (shown.get("other") or {}).get("state") in (None, "same")


def test_update_never_raises_a_status_and_makes_no_review_item(kb):
    lab, mine, cloud = mine_and_twin(kb, status="needs_review")
    rev = cloud_edit(kb, cloud, {"summary_plain": {"ru": "проверено там"}}, status="verified")
    items = kb.execute("SELECT count(*) FROM review_item").fetchone()[0]
    actions.take(kb, ref(mine), {"revision": str(rev), "head": str(head(kb, mine)[0])}, agent=PERSON)
    assert head(kb, mine)[3] == "needs_review"
    assert kb.execute("SELECT count(*) FROM review_item").fetchone()[0] == items


def test_a_moved_record_asks_again(kb):
    lab, mine, cloud = mine_and_twin(kb)
    rev = cloud_edit(kb, cloud, {"summary_plain": {"ru": "там"}})
    seen = head(kb, mine)[0]
    my_edit(kb, mine, {"summary_plain": {"ru": "здесь"}})
    before = snapshot(kb, mine)
    with pytest.raises(VersionError) as e:
        actions.take(kb, ref(mine), {"revision": str(rev), "head": str(seen)}, agent=PERSON)
    assert e.value.code == "version_moved"
    assert snapshot(kb, mine) == before


def test_merge_joins_both_sides_and_asks_where_both_changed(kb):
    lab, mine, cloud = mine_and_twin(kb)
    rev = cloud_edit(kb, cloud, {"label": {"ru": "Порядок обхода цеха"}})
    my_edit(kb, mine, {"summary_plain": {"ru": "Обход дважды в смену"}})
    preview = actions.merge_preview(kb, ref(mine), {"with": str(rev)}, agent=PERSON)
    assert preview["places"] == []
    body = preview["result"]["payload"]
    assert body["label"] == {"ru": "Порядок обхода цеха"} and body["summary_plain"] == {"ru": "Обход дважды в смену"}
    done = actions.merge(kb, ref(mine), {"with": str(rev), "heads": preview["heads"],
                                         "digest": preview["result"]["digest"], "choices": []}, agent=PERSON)
    assert head(kb, mine)[2]["label"] == {"ru": "Порядок обхода цеха"}
    assert len(kb.execute("SELECT parents FROM atom_revision WHERE id = %s",
                          (done["revision_id"],)).fetchone()[0]) == 2
    # both change the same text: a choice is needed, nothing is written without it
    rev2 = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Обход раз в смену"}})
    my_edit(kb, mine, {"summary_plain": {"ru": "Обход трижды в смену"}})
    preview = actions.merge_preview(kb, ref(mine), {"with": str(rev2)}, agent=PERSON)
    assert [p["field"] for p in preview["places"]] == ["summary_plain"]
    before = snapshot(kb, mine)
    with pytest.raises(VersionError) as e:
        actions.merge(kb, ref(mine), {"with": str(rev2), "heads": preview["heads"],
                                      "digest": preview["result"]["digest"], "choices": []}, agent=PERSON)
    assert e.value.code == "choice_missing" and snapshot(kb, mine) == before
    place = preview["places"][0]["id"]
    with pytest.raises(VersionError) as e:            # choices without the digest of what was shown
        actions.merge(kb, ref(mine), {"with": str(rev2), "heads": preview["heads"],
                                      "choices": [{"id": place, "take": "mine"}]}, agent=PERSON)
    assert e.value.code == "version_moved" and snapshot(kb, mine) == before
    with pytest.raises(VersionError) as e:
        actions.merge(kb, ref(mine), {"with": str(rev2), "heads": preview["heads"],
                                      "digest": preview["result"]["digest"],
                                      "choices": [{"id": "summary_plain.ru~0000000000", "take": "mine"}]},
                      agent=PERSON)
    assert e.value.code == "unknown_choice"
    picked = [{"id": place, "take": "mine"}]
    chosen = actions.merge_preview(kb, ref(mine), {"with": str(rev2), "choices": picked, "digest": preview["digest"]},
                                   agent=PERSON)
    actions.merge(kb, ref(mine), {"with": str(rev2), "heads": preview["heads"], "digest": chosen["result"]["digest"],
                                  "choices": picked}, agent=PERSON)
    assert head(kb, mine)[2]["summary_plain"] == {"ru": "Обход трижды в смену"}


def test_keep_mine_writes_nothing_and_quiets_the_version(kb):
    lab, mine, cloud = mine_and_twin(kb)
    rev = cloud_edit(kb, cloud, {"summary_plain": {"ru": "там"}})
    before = snapshot(kb, mine)
    done = actions.keep(kb, ref(mine), {"with": str(rev)}, agent=PERSON)
    assert snapshot(kb, mine) == before
    assert view.other_versions(kb, [ref(mine)]) == {}
    actions.undo(kb, {"answer": done["answer"]}, agent=PERSON)
    assert view.other_versions(kb, [ref(mine)])[ref(mine)]["state"] == "newer"


# --- bulk ---

def _many(kb, n: int):
    lab = cloud_crystal(kb)
    pairs = []
    for i in range(n):
        mine = write(kb, note(f"Запись {i}"), status="verified")
        cloud = twin(kb, mine, lab)
        cloud_edit(kb, cloud, {"summary_plain": {"ru": f"Запись {i}, новая"}}, status="verified")
        pairs.append((mine, cloud))
    return lab, pairs


def test_bulk_update_never_leaves_verified(kb):
    """A bulk update writes at most needs_review and makes no review item."""
    lab, pairs = _many(kb, 3)
    items = kb.execute("SELECT count(*) FROM review_item").fetchone()[0]
    run = actions.crystal_apply(kb, lab, {"action": "update", "stamp": store.summary(kb, lab)["stamp"]}, agent=PERSON)
    assert run["state"] == "done" and run["done"] == 3
    for mine, _ in pairs:
        _, _, payload, status = head(kb, mine)
        assert status == "needs_review" and payload["summary_plain"]["ru"].endswith("новая")
    assert kb.execute("SELECT count(*) FROM review_item").fetchone()[0] == items


def test_bulk_update_is_undone_in_one_step(kb, monkeypatch):
    """Changesets of BATCH records, one undo for all of them: texts, statuses and answers come back."""
    monkeypatch.setattr(actions, "BATCH", 2)
    lab, pairs = _many(kb, 5)
    before = {mine: head(kb, mine)[2:] for mine, _ in pairs}
    run = actions.crystal_apply(kb, lab, {"action": "update", "stamp": store.summary(kb, lab)["stamp"]}, agent=PERSON)
    assert run["done"] == 5
    sets = kb.execute("SELECT count(*) FROM changeset WHERE reason LIKE 'versions run %'").fetchone()[0]
    assert sets == 3
    undone = actions.undo(kb, {"changeset": run["changeset_id"]}, agent=PERSON)
    assert undone == {"undone": 5, "skipped": 0}
    assert {mine: head(kb, mine)[2:] for mine, _ in pairs} == before
    assert kb.execute("SELECT count(*) FROM version_answer WHERE answer = 'update' AND undone_at IS NULL"
                      ).fetchone()[0] == 0


def test_bulk_update_skips_and_counts_a_record_outside_the_template_check(kb):
    """A version that does not pass the check of its kind here is skipped and counted; my row stays."""
    lab, pairs = _many(kb, 2)
    broken = pairs[0][1]
    _, _, payload, _ = head(kb, broken)
    write(kb, {k: v for k, v in payload.items() if k != "basis"} | {"summary_plain": {"ru": "без основания"}},
          record_id=broken, agent="model:server")
    before = snapshot(kb, pairs[0][0])
    run = actions.crystal_apply(kb, lab, {"action": "update", "stamp": store.summary(kb, lab)["stamp"]},
                                agent=PERSON)
    assert (run["done"], run["skipped"]) == (1, 1)
    assert snapshot(kb, pairs[0][0]) == before


def test_bulk_update_skips_a_record_that_moved_after_the_summary(kb):
    lab, pairs = _many(kb, 2)
    stamp = store.summary(kb, lab)["stamp"]
    moved = my_edit(kb, pairs[0][0], {"summary_plain": {"ru": "моя правка"}})
    run = actions.crystal_apply(kb, lab, {"action": "update", "stamp": stamp}, agent=PERSON)
    assert run["done"] == 1 and head(kb, pairs[0][0])[0] == moved


# --- rights: the joined view ---

def test_a_hidden_version_is_answered_as_if_there_were_none(kb):
    lab, mine, cloud = mine_and_twin(kb)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "там"}})
    main = kb.execute("SELECT crystal FROM atom WHERE id = %s", (mine,)).fetchone()[0]
    with visibility.using([main]):
        assert view.record_versions(kb, mine, agent="model:cloud-claude") is None
        assert view.other_versions(kb, [ref(mine)]) == {}
        assert view.for_agent(kb, mine) == []
    assert view.record_versions(kb, mine, agent=PERSON) is not None


def test_update_warns_when_a_grant_covers_only_my_crystal(kb):
    lab, mine, cloud = mine_and_twin(kb)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "там"}})
    main = kb.execute("SELECT crystal FROM atom WHERE id = %s", (mine,)).fetchone()[0]
    kb.execute("INSERT INTO oauth_client (id, kind, name, redirect_uris) VALUES ('client-one', 'dcr', 'Claude', "
               "ARRAY['https://claude.ai/cb'])")
    kb.execute("INSERT INTO oauth_grant (id, client, client_name, client_host, agent, scope, crystals, resource) "
               "VALUES (%s, 'client-one', 'Claude', 'claude.ai', 'model:cloud-claude', 'amemo.read', %s, 'r')",
               (uuid7(), [main]))
    shown = view.record_versions(kb, mine, agent=PERSON)
    assert [c["name"] for c in shown["exposes"]["chats"]] == ["Claude"]


def test_search_and_lists_show_one_record(kb):
    lab, mine, cloud = mine_and_twin(kb)
    hits = [{"ref": ref(mine)}, {"ref": ref(cloud)}]
    assert [h["ref"] for h in view.fold_search(kb, hits)] == [ref(mine)]
    assert view.fold_ids(kb, [mine, cloud]) == {cloud}
    assert view.fold_search(kb, [{"ref": ref(cloud)}])[0]["ref"] == ref(cloud)     # only the cloud one matched


def test_different_records_are_never_shown_as_versions(kb):
    lab, mine, cloud = mine_and_twin(kb)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "там"}})
    done = actions.different(kb, ref(mine), {"crystal": str(lab)}, agent=PERSON)
    assert view.record_versions(kb, mine, agent=PERSON) is None
    actions.undo(kb, {"answer": done["answer"]}, agent=PERSON)
    assert view.record_versions(kb, mine, agent=PERSON)["other"]["state"] == "newer"


@pytest.mark.parametrize("status", store.RETIRED)
def test_equal_retired_cloud_copies_leave_both_summary_counts_in_sql_and_in_facts(kb, status):
    lab, _, plain = mine_and_twin(kb)
    mine = write(kb, note("Проверка"))
    other = twin(kb, mine, lab, note("Проверка", confidence=0.5))  # equal keys, different hashes
    same, rest = store.crystal_pairs_split(kb, lab)
    assert same == 1 and [p.mine for p in rest] == [mine]
    live = store.summary(kb, lab)
    assert live["total"] == live["shared"] == live["counts"]["same"] == 2
    kb.execute("UPDATE atom SET status = %s WHERE id = ANY(%s)", (status, [plain, other]))
    retired = store.summary(kb, lab)
    assert retired["total"] == retired["shared"] == 0 and not any(retired["counts"].values())
    assert store.shown(kb, lab, retired["stamp"]).heads == {}
    assert store.row_of(store.record_facts(kb, mine)[0]) is None


def test_one_cloud_record_shared_with_two_personal_crystals_counts_once_but_keeps_both_actions(kb):
    from amemo import crystals

    lab = cloud_crystal(kb)
    home = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    mine = write(kb, note("Обход"))
    other = write(kb, note("Обход"), crystal=home)
    kb.execute("UPDATE atom SET origin = %s WHERE id = %s", (mine, other))
    cloud = twin(kb, mine, lab, pair=False)
    equal = store.summary(kb, lab)
    assert equal["total"] == equal["shared"] == equal["counts"]["same"] == 1
    pairs = store.pairs_of(kb, cloud)
    assert {p.mine for p in pairs} == {mine, other}
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Проверка утром"}})
    changed = store.summary(kb, lab)
    assert changed["total"] == changed["shared"] == 1 and changed["counts"]["newer"] == 2
    assert set(store.shown(kb, lab, changed["stamp"]).heads) == {str(p.id) for p in pairs}
    assert set(view.row_records(kb, lab, "newer")) == {ref(mine), ref(other)}


def test_pair_equal_pairs_equal_records_and_is_undone(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Одинаковая запись"))
    cloud = write(kb, note("Одинаковая запись"), crystal=lab, agent="model:server")
    run = actions.crystal_apply(kb, lab, {"action": "pair_equal", "stamp": store.summary(kb, lab)["stamp"]}, agent=PERSON)
    assert run["done"] == 1
    assert kb.execute("SELECT cloud FROM version_pair WHERE mine = %s", (mine,)).fetchone()[0] == cloud
    actions.undo(kb, {"pairing": run["pairing"]}, agent=PERSON)
    assert kb.execute("SELECT count(*) FROM version_pair").fetchone()[0] == 0


def test_answers_are_append_only(kb):
    lab, mine, cloud = mine_and_twin(kb)
    (f,) = store.record_facts(kb, mine)
    answer = store.answer(kb, f.pair, "keep", agent=PERSON)
    with pytest.raises(Exception):
        kb.execute("UPDATE version_answer SET answer = 'update' WHERE id = %s", (answer,))
    with pytest.raises(Exception):
        kb.execute("UPDATE version_answer SET seen_body = %s WHERE id = %s", (Jsonb({"x": 1}), answer))


def test_own_version_of_a_cloud_record_is_paired_at_once(kb):
    lab = cloud_crystal(kb)
    cloud = write(kb, note("Облачная запись"), crystal=lab, agent="model:server", status="verified")
    done = actions.own(kb, ref(cloud), {}, agent=PERSON)
    mine = uuid.UUID(done["ref"].split(":", 1)[1])
    assert done["created"] is True
    found = kb.execute("SELECT found, cloud FROM version_pair WHERE mine = %s", (mine,)).fetchone()
    assert found == ("own", cloud)
    again = actions.own(kb, ref(cloud), {}, agent=PERSON)
    assert again["created"] is False and again["ref"] == done["ref"]


def test_own_version_of_an_unwritten_text_goes_on_from_its_base(kb):
    """«Сохранить у себя» when a shared text is over for this person: the typed text, compared from now on with the
    revision it goes on from, not with a later one."""
    lab = cloud_crystal(kb)
    cloud = write(kb, note("Обход утром"), crystal=lab, agent="model:server", status="verified")
    base, _, body, _ = head(kb, cloud)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Обход утром и вечером"}})
    typed = {**body, "label": {"ru": "Обход утром, набрано вместе"}, "tags": []}
    done = actions.own(kb, ref(cloud), {"payload": typed, "base": str(base)}, agent=PERSON)
    mine = uuid.UUID(done["ref"].split(":", 1)[1])
    assert done["created"] is True and done["answer"]
    assert head(kb, mine)[2]["label"] == {"ru": "Обход утром, набрано вместе"}
    assert head(kb, mine)[2]["summary_plain"] == {"ru": "Обход утром"}
    (f,) = store.record_facts(kb, mine)
    assert f.pair.cloud == cloud and str(f.base_revision) == str(base)
    assert f.state.kind == Kind.BOTH_CHANGED and f.state.places == 0
    # pressed twice: one record
    again = actions.own(kb, ref(cloud), {"payload": typed, "base": str(base)}, agent=PERSON)
    assert again["created"] is False and again["ref"] == done["ref"]


def test_an_unwritten_text_never_changes_the_own_version_that_is_there(kb):
    lab = cloud_crystal(kb)
    cloud = write(kb, note("Обход утром"), crystal=lab, agent="model:server", status="verified")
    base, _, body, _ = head(kb, cloud)
    first = uuid.UUID(actions.own(kb, ref(cloud), {}, agent=PERSON)["ref"].split(":", 1)[1])
    before = snapshot(kb, first)
    typed = {**body, "summary_plain": {"ru": "Набрано вместе"}}
    done = actions.own(kb, ref(cloud), {"payload": typed, "base": str(base)}, agent=PERSON)
    apart = uuid.UUID(done["ref"].split(":", 1)[1])
    assert done["created"] is True and done["answer"] is None and apart != first
    assert head(kb, apart)[2]["summary_plain"] == {"ru": "Набрано вместе"}
    assert snapshot(kb, first) == before
    assert [r[0] for r in kb.execute("SELECT mine FROM version_pair WHERE cloud = %s", (cloud,))] == [first]


def test_an_unwritten_text_with_an_unknown_base_is_kept_apart(kb):
    lab = cloud_crystal(kb)
    cloud = write(kb, note("Обход утром"), crystal=lab, agent="model:server", status="verified")
    other = write(kb, note("Другая запись"), crystal=lab, agent="model:server", status="verified")
    body = head(kb, cloud)[2]
    done = actions.own(kb, ref(cloud), {"payload": body, "base": str(uuid7())}, agent=PERSON)
    assert done["created"] is True and done["answer"] is None
    assert kb.execute("SELECT count(*) FROM version_pair").fetchone()[0] == 0
    records = kb.execute("SELECT count(*) FROM atom").fetchone()[0]
    for bad, code in (({"payload": "text"}, "bad_request"), ({"payload": {}}, "bad_request"),
                      ({"payload": body, "base": "5"}, "bad_request"),
                      ({"payload": body, "from": str(head(kb, cloud)[0])}, "bad_request"),
                      ({"payload": body, "base": str(head(kb, other)[0])}, "not_found")):
        with pytest.raises(VersionError) as e:
            actions.own(kb, ref(cloud), bad, agent=PERSON)
        assert e.value.code == code
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == records


def test_an_unwritten_text_whose_record_is_gone_becomes_a_record_of_its_own(kb):
    """Its crystal was taken off this computer: every typed word is kept, those of a link and the quote of a source
    too, and nothing leads to what went with the crystal."""
    lost, gone, here = ref(uuid7()), ref(uuid7()), ref(write(kb, note("Датчик В-2")))
    typed = {"kind": "note", "label": {"ru": "Обход «ё»"}, "summary_plain": {"ru": "Обход"},
             "body": {"ru": f"Смотри [[{gone}|паспорт мачты]] и [[{here}|датчик]]."},
             "about": [gone, here], "derived_from": [gone],
             "sources": [{"object": f"obj:{uuid7()}", "object_version": 1, "quote": "Отвес не больше 2°\nпо высоте"}]}
    sent = {"payload": typed, "base": str(uuid7())}
    done = actions.own(kb, lost, sent, agent=PERSON)
    assert done["created"] is True and done["answer"] is None and done["status"] == "needs_review"
    body = head(kb, uuid.UUID(done["ref"].split(":", 1)[1]))[2]
    assert body["label"] == typed["label"] and body["about"] == [here] and body["basis"] == "author"
    assert body["body"]["ru"] == f"Смотри паспорт мачты и [[{here}|датчик]].\n\n> Отвес не больше 2°\n> по высоте"
    assert "sources" not in body and "derived_from" not in body
    # pressed twice: one record
    again = actions.own(kb, lost, sent, agent=PERSON)
    assert again["created"] is False and again["ref"] == done["ref"]
    # without a typed text there is nothing to keep
    with pytest.raises(records.RecordNotFound):
        actions.own(kb, lost, {}, agent=PERSON)


# --- tag renames since the base are not a change of every line (scenario 7) ---

def _tagged(kb, text="Обход #alpha"):
    lab = cloud_crystal(kb)
    mine = write(kb, note(text, tags=["alpha"]) | {"summary_plain": {"ru": text}})
    cloud = twin(kb, mine, lab)
    return lab, mine, cloud


def _rename(kb, record_ids, agent="person:bob"):
    """#alpha renamed to #beta in these records only, as amemo.tags writes it (a changeset with amem.tags/1). In
    these tests the cloud crystal has no remote row, so tags.rename would rename its rows too; at home it skips a
    connected crystal, and the cloud crystal's renames arrive with its changesets."""
    from amemo import authorship, records, tags
    items = []
    for rid in record_ids:
        _, _, payload, _ = head(kb, rid)
        body = tags.rewrite({**payload, "tags": ["beta" if t == "alpha" else t for t in payload["tags"]]},
                            "alpha", "beta")
        items.append(records.Item("atom", body, rid))
    for start in range(0, len(items), 500):
        records.commit(kb, items[start:start + 500], agent=agent, check_report=authorship.tag_report("alpha", "beta"))


def _cloud_rename(kb, cloud):
    _rename(kb, [cloud])


def test_a_tag_renamed_at_home_and_text_edited_in_the_cloud_merge_without_a_question(kb):
    lab, mine, cloud = _tagged(kb)
    _rename(kb, [mine], agent=PERSON)
    rev = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Обход #alpha дважды"}})
    (f,) = store.record_facts(kb, mine)
    assert f.renames_own == [("alpha", "beta")] and f.state.places == 0
    preview = actions.merge_preview(kb, ref(mine), {"with": str(rev)}, agent=PERSON)
    assert preview["places"] == []
    assert preview["result"]["payload"]["tags"] == ["beta"]
    assert "дважды" in preview["result"]["payload"]["summary_plain"]["ru"]


def test_a_tag_renamed_in_the_cloud_and_text_edited_at_home(kb):
    lab, mine, cloud = _tagged(kb)
    _cloud_rename(kb, cloud)
    my_edit(kb, mine, {"summary_plain": {"ru": "Обход #alpha утром"}})
    (f,) = store.record_facts(kb, mine)
    assert f.renames_cloud == [("alpha", "beta")] and f.state.places == 0


def test_a_tag_renamed_on_both_sides_is_the_same_record(kb):
    lab, mine, cloud = _tagged(kb)
    _rename(kb, [mine], agent=PERSON)
    _cloud_rename(kb, cloud)
    shown = view.record_versions(kb, mine, agent=PERSON)
    assert not shown or (shown.get("other") or {}).get("state") in (None, "same")
    assert store.summary(kb, lab)["counts"]["same"] == 1


@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
def test_a_tag_renamed_in_5000_records_asks_nothing(kb):
    from versions_support import many, twins
    lab = cloud_crystal(kb)
    mine = many(kb, [note(f"Запись {i} #alpha", tags=["alpha"]) for i in range(5000)])
    clouds = twins(kb, mine, lab)
    _rename(kb, mine, agent=PERSON)                       # at home
    _rename(kb, clouds[:2500])                            # and on the server, for half of them
    counts = store.summary(kb, lab)["counts"]
    assert counts["same"] == 2500 and counts["mine_newer"] == 2500          # renamed only at home: mine goes on
    assert counts["look"] == counts["newer"] == counts["sets_only"] == 0
    # the other half is also edited on the server: both sides changed, and the rename is no place to choose
    from versions_support import edit_many
    bodies = dict(kb.execute("SELECT atom_id, payload FROM atom_current WHERE atom_id = ANY(%s)",
                             (clouds[2500:],)).fetchall())
    edit_many(kb, {c: {**b, "label": {"ru": b["label"]["ru"] + ", сервер"}} for c, b in bodies.items()})
    both = [f for f in store.facts(kb, store.crystal_pairs(kb, lab)) if f.state.kind == Kind.BOTH_CHANGED]
    assert len(both) == 2500 and all(f.state.places == 0 for f in both)
    assert all(f.renames_own == [("alpha", "beta")] for f in both)
