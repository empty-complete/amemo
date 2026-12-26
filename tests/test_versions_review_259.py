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
               (str(uuid.uuid4()), [personal]))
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
    main = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Основная облачная правка"}})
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

