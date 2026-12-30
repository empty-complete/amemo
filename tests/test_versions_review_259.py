"""The service half of the review of PR 259 (decisions 1-16 of briefs/review-259-service.md), each over the real
HTTP route of a person's own amemo: the versions graph, the strip of a record, the merge, the send preview, the
summary of a cloud crystal and its bulk run, the list with the versions filter."""
import time
import uuid

import pytest

from amemo import db, review
from amemo.ids import uuid7
from amemo.versions import store
from check_support import CHECK_PACK
from merge_support import link
from versions_support import cloud_crystal, cloud_edit, head, my_edit, twin, write

V1 = "/api/v1"
PERSON = "person:ann"
SAME = {"Sec-Fetch-Site": "same-origin"}


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


@pytest.fixture
def app(serve, kb):
    """The person's own service on the same database, with the person's cookie."""
    client = serve({"AMEMO_PACKS": str(CHECK_PACK), "AMEMO_BACKEND": "none"})
    client.get(f"{V1}/session", headers=SAME).raise_for_status()
    return client


def note(text: str, **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author", **extra}


def ref(record_id) -> str:
    return f"atm:{record_id}"


def ok(answer, status=200) -> dict:
    assert answer.status_code == status, answer.text
    return answer.json()


def get(app, path, **params) -> dict:
    return ok(app.get(f"{V1}{path}", params=params, headers=SAME))


def post(app, path, body, status=200) -> dict:
    return ok(app.post(f"{V1}{path}", json=body, headers=SAME), status)


def connected(kb, crystal, *, role="member"):
    """The remote of the cloud crystal, online (after the cloud rows are written: then they change only by sync)."""
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync, sync_state) "
               "VALUES (%s, 'lab', 'https://team.example', 't', %s, %s, true, 'in_sync')", (uuid7(), crystal, role))


def pair(kb, text="Порядок обхода", **extra):
    lab = cloud_crystal(kb)
    mine = write(kb, note(text, **extra), status="verified")
    cloud = twin(kb, mine, lab)
    return lab, mine, cloud


def apart(kb):
    """Both changed the same words since the base: one place on summary_plain."""
    lab, mine, cloud = pair(kb)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Порядок обхода, облачный вариант"}})
    my_edit(kb, mine, {"summary_plain": {"ru": "Порядок обхода, мой вариант"}})
    return lab, mine, cloud


def graph(app, record_id, **params) -> dict:
    return get(app, f"/records/{ref(record_id)}/versions", **params)


# --- decision 1: every line but mine says who would read its text ---

def test_every_line_but_mine_names_the_chats_that_would_read_its_text(app, kb):
    lab, mine, cloud = pair(kb)
    personal = kb.execute("SELECT crystal FROM atom WHERE id = %s", (mine,)).fetchone()[0]
    kb.execute("INSERT INTO oauth_client (id, kind, name, redirect_uris) VALUES ('client-one', 'dcr', 'Claude', "
               "ARRAY['https://claude.ai/cb'])")
    kb.execute("INSERT INTO oauth_grant (id, client, client_name, client_host, agent, scope, crystals, resource) "
               "VALUES (%s, 'client-one', 'Claude', 'claude.ai', 'model:cloud-claude', 'amemo.read', %s, 'r')",
               (uuid7(), [personal]))
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Порядок обхода, облачный вариант"}})
    shown = graph(app, mine)
    own, other = shown["versions"][0], shown["versions"][1]
    assert own["kind"] == "own" and "exposes" not in own
    assert other["exposes"]["chats"] == [{"id": other["exposes"]["chats"][0]["id"], "name": "Claude"}]
    # the cloud record without an own version: into the main personal crystal («Вести свою»)
    alone = write(kb, note("Только в облаке"), crystal=lab, status="verified")
    first = graph(app, alone)["versions"][0]
    assert first["kind"] == "cloud" and [c["name"] for c in first["exposes"]["chats"]] == ["Claude"]


# --- decision 2: the service folds nothing; revision names a dot that must be in the answer ---

def test_every_dot_comes_and_a_named_revision_is_on_the_page_or_said_missing(app, kb):
    lab, mine, cloud = pair(kb)
    for i in range(6):
        my_edit(kb, mine, {"summary_plain": {"ru": f"Порядок обхода, правка {i}"}})
    whole = graph(app, mine)
    assert all("folded" not in n for n in whole["nodes"])
    assert len([n for n in whole["nodes"] if n["line"] == "mine"]) == 7 and whole["wanted"] is None
    first = graph(app, mine, revision="1", limit="2")
    one = next(n for n in whole["nodes"] if n["line"] == "mine" and n["n"] == 1)
    assert first["wanted"] == {"revision": "1", "id": one["id"], "found": True}
    assert one["id"] in [n["id"] for n in first["nodes"]]
    by_id = graph(app, mine, revision=one["id"], limit="2")
    assert by_id["wanted"]["found"] is True and one["id"] in [n["id"] for n in by_id["nodes"]]
    missing = graph(app, mine, revision="99")
    assert missing["wanted"] == {"revision": "99", "id": None, "found": False}


# --- decision 3: the versions row obeys every other filter of the list ---

def test_the_versions_row_obeys_tag_kind_and_folder(app, kb):
    lab = cloud_crystal(kb)
    tagged = write(kb, note("Первая", tags=["проект"]), status="verified")
    plain = write(kb, note("Вторая"), status="verified")
    for mine in (tagged, plain):
        cloud = twin(kb, mine, lab)
        cloud_edit(kb, cloud, {"summary_plain": {"ru": "Облачная правка"}})
    every = get(app, "/records", versions="newer", crystal=str(lab))
    assert sorted(i["ref"] for i in every["items"]) == sorted([ref(tagged), ref(plain)]) and every["total"] == 2
    only = get(app, "/records", versions="newer", crystal=str(lab), tag="проект")
    assert [i["ref"] for i in only["items"]] == [ref(tagged)] and only["total"] == 1
    none = get(app, "/records", versions="newer", crystal=str(lab), kind="document")
    assert none["items"] == [] and none["total"] == 0
    assert app.get(f"{V1}/records", params={"versions": "newer"}, headers=SAME).status_code == 400


# --- decision 5: previews take choices and answer the result digest; the write takes only it ---

def test_the_merge_writes_exactly_the_previewed_text_by_its_result_digest(app, kb):
    lab, mine, cloud = apart(kb)
    other = str(head(kb, cloud)[0])
    path = f"/records/{ref(mine)}/versions/merge"
    first = post(app, f"{path}/preview", {"with": other})
    [place] = first["places"]
    assert first["result"]["open"] == 1
    choices = [{"id": place["id"], "take": "other"}]
    chosen = post(app, f"{path}/preview", {"with": other, "choices": choices, "digest": first["digest"]})
    assert chosen["result"]["open"] == 0
    assert chosen["result"]["payload"]["summary_plain"]["ru"] == "Порядок обхода, облачный вариант"
    # the digest of the places is not the digest of the text: the write refuses it
    post(app, path, {"with": other, "heads": chosen["heads"], "choices": choices, "digest": first["digest"]}, 409)
    # other choices than the previewed ones give another text: refused too
    post(app, path, {"with": other, "heads": chosen["heads"], "choices": [{"id": place["id"], "take": "mine"}],
                     "digest": chosen["result"]["digest"]}, 409)
    post(app, path, {"with": other, "heads": chosen["heads"], "choices": choices,
                     "digest": chosen["result"]["digest"]})
    assert head(kb, mine)[2]["summary_plain"]["ru"] == "Порядок обхода, облачный вариант"


# --- decision 6: a place says what it is ---

def test_a_place_names_its_field_language_and_whether_own_text_can_be_written(app, kb):
    lab, mine, cloud = apart(kb)
    preview = post(app, f"/records/{ref(mine)}/versions/merge/preview", {"with": str(head(kb, cloud)[0])})
    [place] = preview["places"]
    assert (place["field"], place["slot"], place["lang"], place["name"]) == ("summary_plain", "ru", "ru", None)
    assert place["own_text"] is True and place["part"] is None


def test_an_empty_list_the_editor_sends_is_no_change(app, kb):
    # read-20 live-2: the editor sends an entry with an empty key (selectors: []), the stored one has no such key; the
    # untouched source of a record stood twice in the joined text. The draft is read as a save writes it
    lab, mine, cloud = apart(kb)
    revision, _, payload = head(kb, mine)[:3]
    room = {"property": "room", "value_text": "12"}
    asked = post(app, f"/records/{ref(mine)}/versions/draft/preview", {
        "base_revision": str(revision), "payload": {**payload, "aliases": [], "qualifiers": [{**room, "label": {}}]}})
    assert asked["places"] == [] and asked["result"]["payload"]["qualifiers"] == [room]


def test_a_place_in_a_text_counts_its_unit_from_one_and_a_value_is_named_whole(kb):
    from amemo.versions import actions, merge
    text = merge.Place("body.ru@0-1~abc", "a", "b", "c", text=True)
    assert actions._place_json(text)["part"] == 1 and actions._place_json(text)["lang"] == "ru"
    value = merge.Place("content.values[load@temperature=20Cel]~abc", [1], [2], [3])
    shown = actions._place_json(value)
    assert (shown["slot"], shown["name"], shown["part"], shown["own_text"]) == \
        ("values[load@temperature=20Cel]", "load@temperature=20Cel", None, False)


# --- decision 7: a suggestion names its author, its time and its local dot ---

def test_a_suggestion_names_its_author_time_and_local_dot_and_head_stays(app, kb, monkeypatch):
    lab, mine, cloud = pair(kb)
    suggestion = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Предложение Бориса"}}, agent="person:bob")
    at = kb.execute("SELECT recorded_at FROM atom_revision WHERE id = %s", (suggestion,)).fetchone()[0]
    time.sleep(0.01)
    main = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Основная облачная правка"}}, agent="person:vera")
    real = store._proposals

    def waiting(conn, out):
        real(conn, out)
        for f in out:
            if f.cloud is not None:
                f.proposal = {"item": uuid.uuid4(), "agent": "person:bob", "at": at, "mine": False,
                              "revision": uuid.uuid4(), "local": suggestion}
    monkeypatch.setattr(store, "_proposals", waiting)
    other = get(app, f"/records/{ref(mine)}")["versions"]["other"]
    assert other["state"] == "suggested_other" and other["suggested"] == str(suggestion)
    assert other["at"] == at.isoformat()                 # the suggestion's time, not the main cloud text's
    assert other["head"] == str(main)                    # take, keep and merge still carry the main text
    # who is the suggestion's author, Boris, not the author of the main cloud edit (svc2-7)
    from amemo.versions import view
    assert other["who"] == view._who(kb, *view._author(kb, suggestion))
    assert other["who"] != view._who(kb, *view._author(kb, main))


# --- decision 8: my current dot offers sending whenever the strip does, also after «Оставить мою» ---

def test_my_current_dot_offers_send_after_keep_and_an_edit(app, kb):
    lab, mine, cloud = pair(kb)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Облачная правка"}})
    connected(kb, lab)
    post(app, f"/records/{ref(mine)}/versions/keep", {"with": str(head(kb, cloud)[0])})
    my_edit(kb, mine, {"summary_plain": {"ru": "Моя правка после «Оставить мою»"}})
    strip = get(app, f"/records/{ref(mine)}")["versions"]
    assert strip["can"]["send"] is True
    [current] = [n for n in graph(app, mine)["nodes"] if n["line"] == "mine" and n["current"]]
    assert "send" in current["can"]


# --- decision 10: sending with open places is refused with a reason of its own ---

def test_sending_with_a_place_both_changed_is_blocked_as_places_open(app, kb):
    lab, mine, cloud = apart(kb)
    connected(kb, lab)
    preview = post(app, f"/records/{ref(mine)}/versions/send/preview", {"crystal": str(lab)})
    assert preview["blocked"] == "places_open" and preview["places"] == 1
    refused = app.post(f"{V1}/records/{ref(mine)}/versions/send", headers=SAME,
                       json={"crystal": str(lab), "digest": preview["digest"], "head": str(head(kb, mine)[0])})
    assert refused.status_code == 409 and refused.json()["code"] == "places_open"


# --- decision 12: taking an older text of mine keeps its writer ---

def test_taking_an_older_text_of_mine_keeps_its_writer_as_restored(app, kb):
    lab, mine, cloud = pair(kb)
    first = head(kb, mine)[0]
    my_edit(kb, mine, {"summary_plain": {"ru": "Вторая редакция"}}, agent="person:bob")
    done = post(app, f"/records/{ref(mine)}/versions/take", {"revision": str(first), "head": str(head(kb, mine)[0])})
    writer, restored = kb.execute("SELECT writer, restored_from FROM catalyst_credit WHERE revision = %s",
                                  (done["revision_id"],)).fetchone()
    assert writer == PERSON and str(restored) == str(first)


# --- decision 14: a bulk run has its total at the click and stays readable until its undo ---

def test_pair_equal_of_independent_cards_can_be_undone_after_a_summary_with_no_rows(app, kb):
    lab = cloud_crystal(kb)
    card = {"kind": "document", "label": {"ru": "Смета"}, "bib": {"type": "report", "title": "Смета"}}
    mine = write(kb, card)
    cloud = write(kb, card, crystal=lab, agent="model:server")
    path = f"/crystals/{lab}/versions"
    before = get(app, path)
    assert before["total"] == before["shared"] == 0 and before["counts"]["equal"] == 1
    assert store.equal_candidates(kb, lab) == [(mine, cloud)]
    assert store.shown(kb, lab, before["stamp"]).heads == {}
    run = post(app, path, {"action": "pair_equal", "stamp": before["stamp"]})
    assert run["pairing"] and run["done"] == run["total"] == before["counts"]["equal"]
    paired = get(app, path)
    assert paired["total"] == paired["shared"] == 0 and not any(paired["counts"].values())
    assert paired["documents"] == {"changed": 0, "newer": 0, "look": 0} and paired["last"] is None
    assert store.pairs_of(kb, mine)[0].cloud == cloud
    assert post(app, "/versions/undo", {"pairing": run["pairing"]}) == {"undone": 1, "skipped": 0}
    assert get(app, path)["counts"] == before["counts"]
    assert store.equal_candidates(kb, lab) == [(mine, cloud)]


def test_a_bulk_run_has_its_total_at_the_click_and_stays_readable_until_its_undo(app, kb):
    lab = cloud_crystal(kb)
    for text in ("Первая", "Вторая"):
        mine = write(kb, note(text), status="verified")
        cloud_edit(kb, twin(kb, mine, lab), {"summary_plain": {"ru": f"{text}, облачная правка"}})
    summary = get(app, f"/crystals/{lab}/versions")
    assert summary["exposes"] == {"chats": [], "catalyst": False} and summary["last"] is None
    started = app.post(f"{V1}/crystals/{lab}/versions", json={"action": "update", "stamp": summary["stamp"]},
                       headers=SAME)
    assert started.status_code in (200, 202), started.text
    assert started.json()["total"] == 2
    deadline = time.monotonic() + 30
    while True:
        last = get(app, f"/crystals/{lab}/versions")["last"]
        if last is not None and last["state"] != "running" or time.monotonic() > deadline:
            break
        time.sleep(0.2)
    assert last["state"] == "done" and (last["done"], last["skipped"], last["total"]) == (2, 0, 2)
    assert get(app, f"/crystals/{lab}/versions")["last"] == last           # read again, as after a reload
    post(app, "/versions/undo", {"changeset": last["changeset_id"]})
    assert get(app, f"/crystals/{lab}/versions")["last"] is None


# --- decision 15: a cloud row that is itself newer gets no mark; a withdrawn cloud line says so ---

@pytest.mark.parametrize("retire_cloud", [False, True])
def test_only_a_changed_retired_cloud_copy_still_needs_a_look(app, kb, retire_cloud):
    lab, mine, cloud = pair(kb)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Облачная правка"}})
    path = f"/crystals/{lab}/versions"
    live = get(app, path)
    assert live["total"] == live["shared"] == live["counts"]["newer"] == 1
    pair_id = str(store.pairs_of(kb, mine)[0].id)
    assert set(store.shown(kb, lab, live["stamp"]).heads) == {pair_id}
    kb.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (cloud if retire_cloud else mine,))
    retired = get(app, path)
    assert retired["total"] == (0 if retire_cloud else 1) and retired["shared"] == 0
    assert {k: v for k, v in retired["counts"].items() if v} == ({"look": 1} if retire_cloud else {})
    assert store.shown(kb, lab, retired["stamp"]).heads == {}
    assert set(store.shown(kb, lab, live["stamp"]).heads) == {pair_id}
    page = get(app, "/records", crystal=str(lab), versions="look")
    assert [r["ref"] for r in page["items"]] == ([ref(mine)] if retire_cloud else [])
    assert get(app, "/records", crystal=str(lab), versions="newer")["items"] == []


def test_a_cloud_row_that_is_newer_has_no_mark_and_a_retired_cloud_line_says_so(app, kb):
    lab, mine, cloud = pair(kb)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Облачная правка"}})
    rows = {i["ref"]: i for i in get(app, "/records", crystal=str(lab))["items"]}
    assert ref(cloud) in rows and "other_version" not in rows[ref(cloud)]
    own = kb.execute("SELECT crystal FROM atom WHERE id = %s", (mine,)).fetchone()[0]
    mine_rows = {i["ref"]: i for i in get(app, "/records", crystal=str(own))["items"]}
    assert mine_rows[ref(mine)]["other_version"]["state"] == "newer"
    kb.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (cloud,))
    line = next(v for v in graph(app, mine)["versions"] if v["kind"] == "cloud")
    assert line["retired"] is True


def test_the_strip_says_why_the_cloud_record_is_out_of_use_and_my_record_can_follow(app, kb):
    """State 4 of the spec: the reason in the line (rejected, out of date, or replaced and by what), and «Отклонить и
    мою» through the review: only my record changes, and only after that press."""
    lab, mine, cloud = pair(kb)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Облачная правка"}})
    for status in ("rejected", "deprecated"):
        kb.execute("UPDATE atom SET status = %s WHERE id = %s", (status, cloud))
        other = get(app, f"/records/{ref(mine)}")["versions"]["other"]
        assert other["state"] == "retired" and other["status"] == status and "into" not in other
    newer = write(kb, note("Новый порядок"), crystal=lab, status="verified")
    link(kb, "supersedes", newer, cloud)
    kb.execute("UPDATE atom SET status = 'superseded' WHERE id = %s", (cloud,))
    seen = get(app, f"/records/{ref(mine)}")["versions"]
    assert seen["other"]["status"] == "superseded" and seen["can"]["keep"] is True
    assert seen["other"]["into"] == {"ref": ref(newer), "label": "Новый порядок"}

    item = post(app, "/review/enqueue", {"ref": ref(mine), "reason": "audit"})["item_id"]
    assert post(app, f"/review/items/{item}/resolve", {"outcome": "refuted"})["status"] == "rejected"
    statuses = dict(kb.execute("SELECT id, status FROM atom WHERE id = ANY(%s)", ([mine, cloud],)).fetchall())
    assert statuses == {mine: "rejected", cloud: "superseded"}


# --- decision 16: an older accepted revision of a cloud record can be written again ---

def test_an_older_accepted_cloud_revision_offers_restore_to_a_member(app, kb):
    lab, mine, cloud = pair(kb)
    older = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Первая облачная правка"}})
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Вторая облачная правка"}})
    connected(kb, lab)
    [dot] = [n for n in graph(app, mine)["nodes"] if n["id"] == str(older)]
    assert dot["can"] == ["take", "merge", "restore"]
    kb.execute("UPDATE remote SET role = 'reader' WHERE crystal = %s", (lab,))
    [dot] = [n for n in graph(app, mine)["nodes"] if n["id"] == str(older)]
    assert "restore" not in dot["can"]


# --- decision 11: the publish preview refuses a record that already has a version there ---

def test_the_publish_preview_refuses_a_record_whose_version_is_already_there(app, kb):
    lab, mine, cloud = pair(kb)
    connected(kb, lab)
    refused = app.post(f"{V1}/crystals/{lab}/publish/preview", json={"refs": [ref(mine)]}, headers=SAME)
    assert refused.status_code == 409 and refused.json()["code"] == "version_there"



# --- second reading of PR 259 ---

def grant(kb, crystal):
    """A chat (Claude) that reads this crystal and no other."""
    kb.execute("INSERT INTO oauth_client (id, kind, name, redirect_uris) VALUES ('client-one', 'dcr', 'Claude', "
               "ARRAY['https://claude.ai/cb']) ON CONFLICT DO NOTHING")
    kb.execute("INSERT INTO oauth_grant (id, client, client_name, client_host, agent, scope, crystals, resource) "
               "VALUES (%s, 'client-one', 'Claude', 'claude.ai', 'model:cloud-claude', 'amemo.read', %s, 'r')",
               (uuid7(), [crystal]))


def test_svc2_1_a_cloud_record_without_an_own_version_names_who_would_read_it_at_home(app, kb):
    from amemo import crystals
    lab = cloud_crystal(kb)
    alone = write(kb, note("Только в облаке"), crystal=lab, status="verified")
    grant(kb, crystals.main_id(kb))
    shown = get(app, f"/records/{ref(alone)}")["versions"]
    assert shown["can"]["own"] is True
    assert [c["name"] for c in shown["exposes"]["chats"]] == ["Claude"]


def kept_and_edited(app, kb):
    """«Оставить мою» on the cloud head, then my edit of the place the cloud changed (show/S2-loop)."""
    lab, mine, cloud = pair(kb)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Порядок обхода, облачный вариант"}})
    connected(kb, lab)
    post(app, f"/records/{ref(mine)}/versions/keep", {"with": str(head(kb, cloud)[0])})
    my_edit(kb, mine, {"summary_plain": {"ru": "Порядок обхода, мой вариант"}})
    return lab, mine, cloud


def merge_from_taken_then_send(app, kb, monkeypatch, lab, mine, cloud):
    from amemo.versions import actions
    # the server is not asked here (no network in tests): the preview's own reasons are what is read
    monkeypatch.setattr(actions, "_server_state", lambda conn, out: ({}, None))
    send = f"/records/{ref(mine)}/versions/send/preview"
    blocked = post(app, send, {"crystal": str(lab)})
    assert blocked["blocked"] == "places_open" and blocked["places"] == 1
    other = str(head(kb, cloud)[0])
    path = f"/records/{ref(mine)}/versions/merge"
    # the usual base (the text last seen) has nothing to choose: the loop of the reading
    assert post(app, f"{path}/preview", {"with": other})["places"] == []
    first = post(app, f"{path}/preview", {"with": other, "base": "taken"})
    [place] = first["places"]
    assert place["field"] == "summary_plain"
    choices = [{"id": place["id"], "take": "mine"}]
    chosen = post(app, f"{path}/preview", {"with": other, "base": "taken", "choices": choices,
                                          "digest": first["digest"]})
    post(app, path, {"with": other, "base": "taken", "heads": chosen["heads"], "choices": choices,
                     "digest": chosen["result"]["digest"]})
    assert head(kb, mine)[2]["summary_plain"]["ru"] == "Порядок обхода, мой вариант"
    after = post(app, send, {"crystal": str(lab)})
    assert after["blocked"] is None and after["places"] == 0, after["blocked"]


def test_svc2_2_after_keep_the_merge_from_the_taken_base_clears_the_send(app, kb, monkeypatch):
    merge_from_taken_then_send(app, kb, monkeypatch, *kept_and_edited(app, kb))


def test_svc2_2_an_older_dot_taken_after_the_head_was_seen_clears_the_send_too(app, kb, monkeypatch):
    lab, mine, cloud = pair(kb)
    older = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Порядок обхода, первая облачная"}})
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Порядок обхода, вторая облачная"}})
    connected(kb, lab)
    post(app, f"/records/{ref(mine)}/versions/keep", {"with": str(head(kb, cloud)[0])})       # the head is seen
    post(app, f"/records/{ref(mine)}/versions/take", {"revision": str(older), "head": str(head(kb, mine)[0])})
    my_edit(kb, mine, {"summary_plain": {"ru": "Порядок обхода, мой вариант"}})
    merge_from_taken_then_send(app, kb, monkeypatch, lab, mine, cloud)


def test_svc2_2_another_base_is_refused(app, kb):
    lab, mine, cloud = kept_and_edited(app, kb)
    post(app, f"/records/{ref(mine)}/versions/merge/preview", {"with": str(head(kb, cloud)[0]), "base": "seen"},
         400)


def test_s5_a_changed_item_comes_with_itself_next_to_its_label(kb):
    from amemo.versions import view
    other = write(kb, note("Цель ссылки"), status="verified")
    a = {**note("Источник"), "qualifiers": [{"quote": "одна цитата", "page": 1, "about": ref(other)}]}
    b = {**note("Источник"), "qualifiers": [{"quote": "одна цитата", "page": 2, "about": ref(other)}]}
    [change] = [c for c in view.changes(kb, a, b) if c["field"] == "qualifiers"]
    assert change["removed"][0]["label"] == change["added"][0]["label"] == "одна цитата"
    assert change["removed"][0]["value"]["page"] == 1 and change["added"][0]["value"]["page"] == 2
    assert change["added"][0]["value"]["about"] == ref(other)        # the local id, not the shared one


def test_r2_web_11_a_named_old_dot_comes_with_every_newer_dot(app, kb):
    lab, mine, cloud = pair(kb)
    for i in range(6):
        my_edit(kb, mine, {"summary_plain": {"ru": f"Порядок обхода, правка {i}"}})
    whole = graph(app, mine)
    one = next(n for n in whole["nodes"] if n["line"] == "mine" and n["n"] == 1)
    page = graph(app, mine, revision="1", limit="2")
    ids = [n["id"] for n in page["nodes"]]
    assert ids[0] == whole["nodes"][0]["id"] and one["id"] in ids      # from the newest through the named one
    assert ids == [n["id"] for n in whole["nodes"]][:len(ids)]
    if page["next"] is not None:
        rest = get(app, f"/records/{ref(mine)}/versions", cursor=page["next"], limit="2")["nodes"]
        assert not set(ids) & {n["id"] for n in rest}


def test_svc2_4_a_bulk_run_whose_read_fails_ends_as_failed(app, kb, monkeypatch):
    from amemo.versions import actions
    lab = cloud_crystal(kb)
    mine = write(kb, note("Первая"), status="verified")
    cloud_edit(kb, twin(kb, mine, lab), {"summary_plain": {"ru": "Первая, облачная правка"}})
    summary = get(app, f"/crystals/{lab}/versions")

    def broken(conn, run):
        raise RuntimeError("the read of the pairs failed")
    monkeypatch.setattr(actions, "_bulk_chosen", broken)
    try:
        with pytest.raises(RuntimeError):
            app.post(f"{V1}/crystals/{lab}/versions", json={"action": "update", "stamp": summary["stamp"]},
                     headers=SAME)
        last = get(app, f"/crystals/{lab}/versions")
        assert last["running"] is None and last["last"]["state"] == "failed"
    finally:
        actions.RUNS.pop(lab, None)


def test_svc2_6_the_summary_names_the_chat_that_would_read_the_cloud_text(app, kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Первая"), status="verified")
    cloud_edit(kb, twin(kb, mine, lab), {"summary_plain": {"ru": "Первая, облачная правка"}})
    personal = kb.execute("SELECT crystal FROM atom WHERE id = %s", (mine,)).fetchone()[0]
    grant(kb, personal)
    assert [c["name"] for c in get(app, f"/crystals/{lab}/versions")["exposes"]["chats"]] == ["Claude"]
    # a chat that reads the cloud crystal too learns nothing new: not named
    kb.execute("UPDATE oauth_grant SET crystals = %s", ([personal, lab],))
    assert get(app, f"/crystals/{lab}/versions")["exposes"]["chats"] == []
