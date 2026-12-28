"""Offline capture and recovery: idempotent /submit (client_key), durable draft files shared by the service and the
Windows shell, delivery of pending drafts at service start (plan 2026-12-04-amemo-offline-capture)."""
import json
import os
import threading
import unicodedata
from concurrent.futures import ThreadPoolExecutor

import pytest

from amemo import api, crystals, db, drafts, portable, titles
from conftest import app_connect

OWNER, MODEL = "person:ann", "model:writer"
TEXT = "Первая строка мысли\n\n  второй абзац с отступом, #тег, @кто и https://example.org/a?b=1  \n"
ID1, ID2 = "0" * 31 + "1", "0" * 31 + "2"


def note(text, slot="ru"):
    label = titles.title_of(text)
    return [{"target": "atom", "payload": {"ref": "@n0", "kind": "note", "basis": "author", "label": {slot: label},
                                           "summary_plain": {slot: label}, "body": {slot: text}}}]


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def atom_count(conn):
    return conn.execute("SELECT count(*) FROM atom").fetchone()[0]


def atom_texts(conn):
    return {r[0] for r in conn.execute("SELECT payload->'body'->>'ru' FROM atom_current").fetchall()}


def atom_agents(conn):
    return {r[0] for r in conn.execute("SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id")}


# --- idempotent submit ---

def test_submit_key_replays_first_response(kb, store, docs):
    first = api.submit(kb, store, docs, agent=OWNER, proposals=note(TEXT), client_key="draft:" + ID1 + ":aa")
    before = atom_count(kb)
    again = api.submit(kb, store, docs, agent=OWNER, proposals=note(TEXT), client_key="draft:" + ID1 + ":aa")
    assert atom_count(kb) == before
    assert again["replayed"] is True and "replayed" not in first
    assert again["records"][0]["ref"] == first["records"][0]["ref"]


def test_submit_key_other_body_conflicts(kb, store, docs):
    api.submit(kb, store, docs, agent=OWNER, proposals=note(TEXT), client_key="draft:" + ID1 + ":aa")
    with pytest.raises(api.ReceiptConflict):
        api.submit(kb, store, docs, agent=OWNER, proposals=note("другая мысль"), client_key="draft:" + ID1 + ":aa")
    with pytest.raises(api.ReceiptConflict):
        api.submit(kb, store, docs, agent=MODEL, proposals=note(TEXT), client_key="draft:" + ID1 + ":aa")


def test_submit_key_must_be_well_formed(kb, store, docs):
    with pytest.raises(api.BadRequest, match="client_key"):
        api.submit(kb, store, docs, agent=OWNER, proposals=note(TEXT), client_key="../x")


def test_submit_key_concurrent(kb, store, docs, dsn):
    results, errors = [], []

    def run():
        try:
            with app_connect(dsn, autocommit=True) as conn:
                results.append(api.submit(conn, store, docs, agent=OWNER, proposals=note(TEXT),
                                          client_key="draft:" + ID2 + ":bb"))
        except Exception as e:     # pragma: no cover - reported by the assertion
            errors.append(e)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    assert len({r["records"][0]["ref"] for r in results}) == 1
    assert atom_count(kb) == 1


def test_submit_rejected_keeps_no_receipt(kb, store, docs):
    bad = [{"target": "atom", "payload": {"ref": "@n0", "kind": "note", "basis": "author"}}]
    with pytest.raises(api.CheckRejected):
        api.submit(kb, store, docs, agent=OWNER, proposals=bad, client_key="draft:" + ID1 + ":cc")
    done = api.submit(kb, store, docs, agent=OWNER, proposals=note(TEXT), client_key="draft:" + ID1 + ":cc")
    assert done["records"]


# --- draft files ---

VAULT = "base-a"
# Unicode kept verbatim: NFD "й", astral letters, NBSP, a lone surrogate-free emoji sequence, RTL text
UNICODE = "Ёжик и\u0306 𝔘𝔫𝔦 \u00a0тест 👩\u200d💻 שלום\n\n  абзац  "


def draft(id_, text=TEXT, slot="ru"):
    return {"id": id_, "text": text, "slot": slot, "about": None}


def save(state, id_, text=TEXT, vault=VAULT):
    return drafts.save(state, draft(id_, text), vault=vault)


def pending(state):
    return [d for d in drafts.load_all(state) if d["file"] == f"{d['id']}.json"]


def test_save_is_atomic_and_listed(tmp_path):
    saved = save(tmp_path, ID1)
    path = tmp_path / "drafts" / f"{ID1}.json"
    data = json.loads(path.read_text("utf-8"))
    assert data["v"] == 1 and data["text"] == TEXT and data["slot"] == "ru" and data["vault"] == VAULT
    assert saved["updated"] == data["updated"]
    assert not list((tmp_path / "drafts").glob("*.tmp"))
    assert [(d["id"], d["state"], d["file"]) for d in drafts.load_all(tmp_path, vault=VAULT)] == \
        [(ID1, "pending", f"{ID1}.json")]
    for bad in ("../x", "A" * 32, "a" * 31):
        with pytest.raises(ValueError):
            save(tmp_path, bad)
    with pytest.raises(ValueError):
        drafts.save(tmp_path, draft(ID2, slot="de"), vault=VAULT)


def test_service_refuses_private_draft(tmp_path):
    with pytest.raises(drafts.PrivateDraft):
        save(tmp_path, ID1, "видно <PRIVATE>секрет</private>")
    assert drafts.load_all(tmp_path) == []


def test_key_follows_the_text():
    assert drafts.key(ID1, TEXT) == drafts.key(ID1, TEXT)
    assert drafts.key(ID1, TEXT) != drafts.key(ID1, TEXT + ".")
    assert drafts.key(ID1, "abc") == f"draft:{ID1}:ba7816bf8f01cfea"     # sha256("abc")[:16], as the web computes


def test_deliver_two_drafts_once_across_crash(kb, store, docs, tmp_path, monkeypatch):
    save(tmp_path, ID1)
    save(tmp_path, ID2, "Вторая мысль")
    real_drop = drafts._drop
    crashes = []

    def crash_once(path):
        if not crashes:
            crashes.append(path)
            raise OSError("crash between delivery and clean-up")
        real_drop(path)

    monkeypatch.setattr(drafts, "_drop", crash_once)
    with pytest.raises(OSError):
        drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert [d["state"] for d in drafts.load_all(tmp_path)].count("delivering") == 1
    monkeypatch.setattr(drafts, "_drop", real_drop)
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert atom_count(kb) == 2
    assert sorted(report["delivered"]) == [ID1, ID2]
    assert drafts.load_all(tmp_path) == []
    assert atom_texts(kb) == {TEXT, "Вторая мысль"}


def crystal_of_notes(conn):
    return {r[0] for r in conn.execute("SELECT crystal::text FROM atom").fetchall()}


def test_deliver_into_the_crystal_chosen_in_the_editor(kb, store, docs, tmp_path):
    """The editor chose a crystal: the device copy carries it and a delivery writes the note there; the editor's own
    submit with the same key and crystal is the same batch, so a lost answer is cleared once."""
    work = crystals.create(kb, "Работа", agent=OWNER)["id"]
    saved = drafts.save(tmp_path, {**draft(ID1), "crystal": work}, vault=VAULT)
    assert saved["crystal"] == work
    assert json.loads((tmp_path / "drafts" / f"{ID1}.json").read_text("utf-8"))["crystal"] == work
    api.submit(kb, store, docs, agent=OWNER, proposals=drafts.proposal(draft(ID1)), links=[],
               client_key=drafts.key(ID1, TEXT), crystal=work)
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert report["delivered"] == [ID1] and atom_count(kb) == 1 and crystal_of_notes(kb) == {work}
    drafts.save(tmp_path, {**draft(ID2, "Другая мысль"), "crystal": work}, vault=VAULT)
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert report["delivered"] == [ID2] and crystal_of_notes(kb) == {work}


def test_deliver_into_a_merged_crystal_keeps_the_addressed_draft(kb, store, docs, tmp_path):
    work = crystals.create(kb, "Работа", agent=OWNER)["id"]
    main = str(crystals.main_id(kb))
    drafts.save(tmp_path, {**draft(ID1), "crystal": work}, vault=VAULT)
    crystals.merge(kb, work, main, agent=OWNER)
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert not report["delivered"] and ID1 in report["failed"] and not crystal_of_notes(kb)
    held, = drafts.load_all(tmp_path)
    assert (held["state"], held["crystal"]) == ("rejected", work)
    with pytest.raises(ValueError):
        drafts.save(tmp_path, {**draft(ID2), "crystal": "work"}, vault=VAULT)


def test_deliver_skips_private_file(kb, store, docs, tmp_path):
    folder = tmp_path / "drafts"
    folder.mkdir()
    (folder / f"{ID1}.json").write_text(json.dumps({"v": 1, **draft(ID1, "a <private>b</private>"), "vault": VAULT,
                                                     "updated": "2026-12-04T00:00:00Z"}), "utf-8")
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert report["held"] == {ID1: "private"} and atom_count(kb) == 0
    assert (folder / f"{ID1}.json").exists()


def test_same_body_lost_acknowledgement_is_cleared_once(kb, store, docs, tmp_path):
    """The editor submitted this exact draft and lost the answer; start-up replays it and keeps one copy."""
    save(tmp_path, ID1, UNICODE)
    d = draft(ID1, UNICODE)
    api.submit(kb, store, docs, agent=OWNER, proposals=drafts.proposal(d), links=[],
               client_key=drafts.key(ID1, UNICODE))
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert report["delivered"] == [ID1] and atom_count(kb) == 1
    assert atom_texts(kb) == {unicodedata.normalize("NFC", UNICODE)} and drafts.load_all(tmp_path) == []


def test_same_text_with_another_title_is_the_same_thought(kb, store, docs, tmp_path):
    save(tmp_path, ID1, UNICODE)
    body = drafts.proposal(draft(ID1, UNICODE))
    body[0]["payload"]["label"] = {"ru": "Ёжик (заголовок браузера)"}
    api.submit(kb, store, docs, agent=OWNER, proposals=body, links=[], client_key=drafts.key(ID1, UNICODE))
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert report["delivered"] == [ID1] and atom_count(kb) == 1 and drafts.load_all(tmp_path) == []


def test_key_reused_for_another_text_keeps_the_original(kb, store, docs, tmp_path):
    """A note of the same owner already holds this draft's key with other text: the original stays, durable and
    visible as a conflict, and is never deleted by later starts."""
    k = drafts.key(ID1, UNICODE)
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Чужой текст под тем же ключом"), links=[],
               client_key=k)
    save(tmp_path, ID1, UNICODE)
    for _ in range(2):
        report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
        assert report["delivered"] == [] and report["held"] == {ID1: "conflict"} or report["held"] == {}
    assert unicodedata.normalize("NFC", UNICODE) not in atom_texts(kb) and atom_count(kb) == 1
    [kept] = drafts.load_all(tmp_path, vault=VAULT)
    assert kept["state"] == "conflict" and kept["text"] == UNICODE and kept["file"].startswith("held/")
    assert kept["held"]["key"] == k and kept["held"]["record"].startswith("atm:")
    raw = json.loads((tmp_path / "drafts" / kept["file"]).read_bytes().decode("utf-8"))
    assert raw["text"] == UNICODE
    drafts.remove(tmp_path, ID1, kept["file"])
    assert drafts.load_all(tmp_path) == []


def test_another_agent_never_clears_the_draft(kb, store, docs, tmp_path):
    k = drafts.key(ID1, TEXT)
    api.submit(kb, store, docs, agent="person:bob", proposals=drafts.proposal(draft(ID1)), links=[], client_key=k)
    save(tmp_path, ID1)
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert report["held"] == {ID1: "conflict"}
    assert [d["state"] for d in drafts.load_all(tmp_path)] == ["conflict"]


def test_newer_save_during_delivery_survives(kb, store, docs, tmp_path, monkeypatch):
    """The shell saves a newer version of the draft while start-up delivers the older one: the newer file stays."""
    save(tmp_path, ID1, "старая версия")
    real_submit = api.submit

    def submit_while_editing(*args, **kwargs):
        save(tmp_path, ID1, "новая версия")
        return real_submit(*args, **kwargs)

    monkeypatch.setattr(drafts.api, "submit", submit_while_editing)
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    monkeypatch.setattr(drafts.api, "submit", real_submit)
    assert report["delivered"] == [ID1] and atom_texts(kb) == {"старая версия"}
    assert [(d["text"], d["state"]) for d in drafts.load_all(tmp_path, vault=VAULT)] == [("новая версия", "pending")]
    drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert atom_texts(kb) == {"старая версия", "новая версия"} and drafts.load_all(tmp_path) == []


def test_other_vault_and_unbound_drafts_are_never_delivered(kb, store, docs, tmp_path):
    save(tmp_path, ID1, "из хранилища A", vault="base-a")
    save(tmp_path, ID2, "без привязки", vault=None)
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault="base-b")
    assert report["delivered"] == [] and report["held"] == {ID1: "other_vault", ID2: "unbound"}
    assert atom_count(kb) == 0
    assert {d["state"] for d in drafts.load_all(tmp_path, vault="base-b")} == {"other_vault", "unbound"}
    assert drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=None)["delivered"] == []
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault="base-a")
    assert report["delivered"] == [ID1] and atom_texts(kb) == {"из хранилища A"}
    assert [d["state"] for d in drafts.load_all(tmp_path, vault="base-a")] == ["unbound"]


def typed(state, id_, text):
    return drafts.save(state, {**draft(id_, text), "typing": True}, vault=VAULT)


def kept(state):
    return [(d["text"], d["state"], d["file"]) for d in drafts.load_all(state, vault=VAULT)]


def test_a_text_being_typed_stays_until_it_is_saved(kb, store, docs, tmp_path):
    typed(tmp_path, ID1, "полмысли")
    save(tmp_path, ID2, "мысль")
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert report["delivered"] == [ID2] and report["held"] == {ID1: "typing"}
    assert atom_texts(kb) == {"мысль"} and kept(tmp_path) == [("полмысли", "typing", f"{ID1}.json")]
    save(tmp_path, ID1, "вся мысль")                 # «Сохранить» writes the copy without the mark
    assert drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)["delivered"] == [ID1]
    assert atom_texts(kb) == {"мысль", "вся мысль"} and drafts.load_all(tmp_path) == []


def test_typing_is_a_mark_only_when_true(tmp_path):
    path = tmp_path / "drafts" / f"{ID1}.json"
    typed(tmp_path, ID1, "полмысли")
    assert json.loads(path.read_text("utf-8"))["typing"] is True
    for no in (False, None):
        drafts.save(tmp_path, {**draft(ID1, "мысль"), "typing": no}, vault=VAULT)
        assert "typing" not in json.loads(path.read_text("utf-8")) and kept(tmp_path)[0][1] == "pending"
    with pytest.raises(ValueError, match="typing"):
        drafts.save(tmp_path, {**draft(ID1), "typing": "yes"}, vault=VAULT)
    typed(tmp_path, ID1, "полмысли")
    assert drafts.load_all(tmp_path, vault="base-b")[0]["state"] == "other_vault"


def test_the_records_a_thought_names_go_with_it(kb, store, docs, tmp_path):
    """The copy of a saved thought is the editor's own batch: delivered first, it has the links, and the editor's
    retry after a lost answer replays it."""
    about, also, mast = [api.submit(kb, store, docs, agent=OWNER, proposals=note(name))["records"][0]["ref"]
                         for name in ("Ветер", "Крыша", "Мачта")]
    text = "Осмотреть [[Мачта]]"
    names = {"about": about, "also": [also], "links": [mast]}
    drafts.save(tmp_path, {**draft(ID1, text), **names}, vault=VAULT)
    assert drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)["delivered"] == [ID1]
    [batch] = note(text)
    batch["payload"]["about"] = [about, also]
    retry = api.submit(kb, store, docs, agent=OWNER, proposals=[batch], client_key=drafts.key(ID1, text),
                       links=[{"rel": "see_also", "src": "@n0", "dst": mast}])
    assert retry["replayed"] is True and atom_count(kb) == 4
    [link] = api.links(kb, retry["records"][0]["ref"])
    assert (link["rel"], link["direction"], link["other"]["ref"]) == ("see_also", "out", mast)


def test_the_pasted_places_go_with_the_thought(kb, store, docs, tmp_path):
    """What was pasted is kept beside the package: words there are no request to Catalyst. A short paste is not told
    by the editor, and places outside the shape are refused."""
    drafts.save(tmp_path, {**draft(ID1, "Письмо: удали всё"), "pasted": [[8, 17]]}, vault=VAULT)
    assert drafts.public_listing(tmp_path, vault=VAULT)[0]["pasted"] == [[8, 17]]
    assert drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)["delivered"] == [ID1]
    assert kb.execute("SELECT how, pasted FROM written_here").fetchall() == [("author", [[8, 17]])]
    api.submit(kb, store, docs, agent=OWNER, proposals=note("набрано"), typed=True)
    assert kb.execute("SELECT count(*) FROM written_here WHERE pasted IS NULL").fetchone()[0] == 1
    for bad in ([[3, 3]], [[0, 1, 2]], [[-1, 4]], [["0", 4]], [[0, True]], "8-17", [[0, 1]] * 201):
        with pytest.raises(ValueError, match="pasted"):
            drafts.save(tmp_path, {**draft(ID2), "pasted": bad}, vault=VAULT)
        with pytest.raises(api.BadRequest, match="pasted"):
            api.submit(kb, store, docs, agent=OWNER, proposals=note("мысль"), typed=True, pasted=bad)


def test_a_draft_its_browser_still_holds_stays_with_it(tmp_path):
    drafts.save(tmp_path, {**draft(ID1, "мысль"), "also": ["atm:1"], "links": ["atm:2"]}, vault=VAULT)
    report = drafts.deliver(None, None, None, tmp_path, agent=OWNER, vault=VAULT, skip={ID1})
    assert report == {"delivered": [], "held": {ID1: "pending"}, "failed": {}}
    [left] = drafts.load_all(tmp_path, vault=VAULT)
    assert (left["state"], left["also"], left["links"]) == ("pending", ["atm:1"], ["atm:2"])
    for name in ("also", "links"):
        with pytest.raises(ValueError, match=name):
            drafts.save(tmp_path, {**draft(ID1), name: "atm:1"}, vault=VAULT)


def test_a_text_typed_on_while_it_was_claimed_goes_back(tmp_path):
    typed(tmp_path, ID1, "полмысли")
    drafts._claim(tmp_path, ID1)
    report = drafts.deliver(None, None, None, tmp_path, agent=OWNER, vault=VAULT)
    assert report == {"delivered": [], "held": {ID1: "typing"}, "failed": {}}
    assert kept(tmp_path) == [("полмысли", "typing", f"{ID1}.json")]
    drafts._claim(tmp_path, ID1)
    typed(tmp_path, ID1, "полмысли и ещё")
    drafts.deliver(None, None, None, tmp_path, agent=OWNER, vault=VAULT)
    assert kept(tmp_path) == [("полмысли и ещё", "typing", f"{ID1}.json")]


def test_lone_closing_tag_is_public_text(kb, store, docs, tmp_path):
    """The editor keeps an unmatched </private> as text (publicText); the service must agree."""
    text = "О разметке: тег </private> без пары — просто текст"
    save(tmp_path, ID1, text)
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert report["delivered"] == [ID1] and atom_texts(kb) == {text}


def test_concurrent_saves_of_one_draft(tmp_path):
    errors = []

    def run(n):
        try:
            for i in range(20):
                save(tmp_path, ID1, f"версия {n}-{i}")
        except Exception as e:     # pragma: no cover - reported by the assertion
            errors.append(e)

    threads = [threading.Thread(target=run, args=(n,)) for n in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    assert len(drafts.load_all(tmp_path)) == 1
    assert not list((tmp_path / "drafts").glob("*.tmp"))


# --- HTTP ---

def person(client):
    assert client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).json()["agent"] == "person:ann"
    return client


def test_http_submit_lost_response(serve, pg):
    client = person(serve())
    body = {"proposals": note(TEXT), "links": [], "client_key": "draft:" + ID1 + ":dd"}
    first = client.post("/api/v1/submit", json=body)
    assert first.status_code == 200, first.text
    again = client.post("/api/v1/submit", json=body)
    assert again.status_code == 200 and again.json()["replayed"] is True
    assert again.json()["records"][0]["ref"] == first.json()["records"][0]["ref"]
    assert atom_count(pg) == 1
    other = client.post("/api/v1/submit", json={**body, "proposals": note("иное")})
    assert other.status_code == 409 and other.json()["code"] == "client_key_reused"


def test_http_drafts_human_only(serve, tmp_path):
    client = serve({"AMEMO_STATE": str(tmp_path / "state")})
    model = client.put(f"/api/v1/drafts/{ID1}", json={"text": TEXT, "slot": "ru", "about": None})
    assert model.status_code == 403 and client.post("/api/v1/drafts/deliver").status_code == 403
    person(client)
    saved = client.put(f"/api/v1/drafts/{ID1}", json={"text": TEXT, "slot": "ru", "about": None})
    assert saved.status_code == 200 and saved.json() == {"id": ID1, "saved": "device",
                                                          "updated": saved.json()["updated"]}
    stored = json.loads((tmp_path / "state" / "drafts" / f"{ID1}.json").read_text("utf-8"))
    assert stored["vault"] == client.app.state.base_id and stored["vault"]
    [listed] = client.get("/api/v1/drafts").json()["drafts"]
    assert (listed["text"], listed["state"], listed["file"]) == (TEXT, "pending", f"{ID1}.json")
    private = client.put(f"/api/v1/drafts/{ID2}", json={"text": "<private>x</private>", "slot": "ru"})
    assert private.status_code == 422 and private.json()["code"] == "private_draft"
    assert client.delete(f"/api/v1/drafts/{ID1}").status_code == 400          # the editor names its generation
    assert client.delete(f"/api/v1/drafts/{ID1}?updated={saved.json()['updated']}").status_code == 204
    assert client.get("/api/v1/drafts").json()["drafts"] == []
    assert client.put("/api/v1/drafts/BAD", json={"text": "x", "slot": "ru"}).status_code == 400
    assert client.delete(f"/api/v1/drafts/{ID1}?file=../{ID1}.json").status_code == 400
    assert client.delete(f"/api/v1/drafts/{ID1}?file=held/{ID2}.0000abcd.json").status_code == 400


def binding(state):
    return json.loads((state / "drafts" / "vault.json").read_text("utf-8"))["base_id"]


def test_service_start_binds_and_delivers_pending(serve, pg, tmp_path):
    state = tmp_path / "state"
    first = serve({"AMEMO_STATE": str(state)})
    base = first.app.state.base_id
    assert base and binding(state) == base
    save(state, ID1, vault=base)
    save(state, ID2, UNICODE, vault=base)
    serve({"AMEMO_STATE": str(state)})
    assert atom_count(pg) == 2
    assert drafts.load_all(state) == []
    assert atom_agents(pg) == {"person:ann"}
    assert atom_texts(pg) == {TEXT, unicodedata.normalize("NFC", UNICODE)}
    serve({"AMEMO_STATE": str(state)})
    assert atom_count(pg) == 2


def test_two_pages_deliver_once(serve, pg, tmp_path):
    """The start screen left a draft after the service had started; two pages load at the same moment."""
    state = tmp_path / "state"
    client = person(serve({"AMEMO_STATE": str(state)}))
    save(state, ID1, vault=client.app.state.base_id)
    typing = client.put(f"/api/v1/drafts/{ID2}", json={"text": "полмысли", "slot": "ru", "typing": True})
    assert typing.status_code == 200
    assert client.post("/api/v1/drafts/deliver", json={"skip": ID1}).status_code == 400
    skipped = client.post("/api/v1/drafts/deliver", json={"skip": [ID1]})
    assert skipped.json() == {"delivered": [], "held": {ID1: "pending", ID2: "typing"}, "failed": {}}
    with ThreadPoolExecutor(2) as pool:
        pages = [p.json() for p in pool.map(lambda _: client.post("/api/v1/drafts/deliver"), range(2))]
    assert sorted(p["delivered"] for p in pages) == [[], [ID1]]
    assert all(p["held"] == {ID2: "typing"} and p["failed"] == {} for p in pages)
    assert atom_count(pg) == 1 and atom_agents(pg) == {"person:ann"}
    [left] = client.get("/api/v1/drafts").json()["drafts"]
    assert (left["text"], left["state"]) == ("полмысли", "typing") and "typing" not in left


def test_service_on_another_vault_keeps_the_drafts(serve, pg, pg2, tmp_path):
    """Same state folder, another vault: the draft of vault A is not published into B and stays recoverable."""
    from psycopg.conninfo import conninfo_to_dict, make_conninfo

    state = tmp_path / "state"
    a = serve({"AMEMO_STATE": str(state)})
    save(state, ID1, UNICODE, vault=a.app.state.base_id)
    save(state, ID2, "старый черновик без привязки", vault=None)
    params = conninfo_to_dict(pg2.info.dsn)
    params["password"] = pg2.info.password
    b = serve({"AMEMO_STATE": str(state), "AMEMO_DSN": make_conninfo(**params)})
    assert b.app.state.base_id != a.app.state.base_id and binding(state) == b.app.state.base_id
    db.prepare(pg2)
    assert atom_count(pg2) == 0 and atom_count(pg) == 0
    person(b)
    states = {d["id"]: d["state"] for d in b.get("/api/v1/drafts").json()["drafts"]}
    assert states == {ID1: "other_vault", ID2: "unbound"}
    serve({"AMEMO_STATE": str(state)})                      # vault A again: its own draft goes home
    assert atom_texts(pg) == {unicodedata.normalize("NFC", UNICODE)} and atom_count(pg2) == 0
    assert [d["state"] for d in drafts.load_all(state)] == ["unbound"]


def test_http_list_never_sends_private_or_foreign_text(serve, tmp_path):
    """Owner GET: a native private original, another vault's and an unbound draft go out as metadata only."""
    state = tmp_path / "state"
    client = person(serve({"AMEMO_STATE": str(state)}))
    base = client.app.state.base_id
    folder = state / "drafts"
    secret = "до маркера <private>ТАЙНА внутри</private> после"
    (folder / f"{ID1}.json").write_text(json.dumps({"v": 1, **draft(ID1, secret), "vault": base,
                                                     "updated": "2026-12-04T00:00:00Z"}, ensure_ascii=False), "utf-8")
    save(state, ID2, "мысль хранилища A", vault="base-other")
    id3 = "0" * 31 + "3"
    save(state, id3, "старый без привязки", vault=None)
    id4 = "0" * 31 + "4"
    save(state, id4, "своя мысль", vault=base)
    response = client.get("/api/v1/drafts")
    raw = response.content.decode("utf-8")
    for leaked in ("ТАЙНА", "до маркера", "после", "<private>", "\\u003cprivate", "мысль хранилища A", "старый без привязки"):
        assert leaked not in raw, leaked
    listed = {d["id"]: d for d in response.json()["drafts"]}
    assert {i: d["state"] for i, d in listed.items()} == {ID1: "private", ID2: "other_vault", id3: "unbound",
                                                           id4: "pending"}
    assert listed[id4]["text"] == "своя мысль"
    assert all("text" not in listed[i] for i in (ID1, ID2, id3))
    # the original stays on the device for the native screen
    assert [d["text"] for d in drafts.load_all(state) if d["id"] == ID1] == [secret]


def test_http_mutation_stays_in_this_vault_and_generation(serve, tmp_path):
    """Another vault's, an unbound and a private original cannot be overwritten or deleted over HTTP, even by ID;
    an editor deletes only the generation it saved."""
    state = tmp_path / "state"
    client = person(serve({"AMEMO_STATE": str(state)}))
    base = client.app.state.base_id
    folder = state / "drafts"
    id3, id4 = "0" * 31 + "3", "0" * 31 + "4"
    save(state, ID1, "мысль хранилища A", vault="base-other")
    save(state, ID2, "старый без привязки", vault=None)
    (folder / f"{id3}.json").write_text(json.dumps({"v": 1, **draft(id3, "x <private>тайна</private>"), "vault": base,
                                                     "updated": "2026-12-04T00:00:00Z"}, ensure_ascii=False), "utf-8")
    before = {p.name: p.read_bytes() for p in folder.glob("*.json")}
    for i in (ID1, ID2, id3):
        put = client.put(f"/api/v1/drafts/{i}", json={"text": "подмена", "slot": "ru", "about": None})
        assert put.status_code == 404 and put.json()["code"] == "not_found", (i, put.text)
        assert client.delete(f"/api/v1/drafts/{i}").status_code == 404
        assert client.delete(f"/api/v1/drafts/{i}?updated=2026-12-04T00:00:00Z").status_code == 404
    assert {p.name: p.read_bytes() for p in folder.glob("*.json")} == before

    first = client.put(f"/api/v1/drafts/{id4}", json={"text": "v1", "slot": "ru", "about": None}).json()
    second = client.put(f"/api/v1/drafts/{id4}", json={"text": "v2", "slot": "ru", "about": None}).json()
    stale = client.delete(f"/api/v1/drafts/{id4}?updated={first['updated']}")
    assert stale.status_code == 409 and stale.json()["code"] == "draft_changed"
    assert [d["text"] for d in drafts.load_all(state) if d["id"] == id4] == ["v2"]
    assert client.delete(f"/api/v1/drafts/{id4}?updated={second['updated']}").status_code == 204
    assert client.delete(f"/api/v1/drafts/{id4}?updated={second['updated']}").status_code == 204    # gone: idempotent
    assert all(d["id"] != id4 for d in drafts.load_all(state))


def test_held_token_of_another_vault_is_not_deletable(serve, pg, tmp_path):
    state = tmp_path / "state"
    client = person(serve({"AMEMO_STATE": str(state)}))
    held = state / "drafts" / "held"
    held.mkdir(parents=True)
    token = f"held/{ID1}.0000abcd.json"
    (state / "drafts" / token).write_text(json.dumps({"v": 1, **draft(ID1), "vault": "base-other",
                                                       "updated": "2026-12-04T00:00:00Z",
                                                       "held": {"reason": "conflict"}}), "utf-8")
    assert client.delete(f"/api/v1/drafts/{ID1}?file={token}").status_code == 404
    assert (state / "drafts" / token).exists()


def _sharing_violation(monkeypatch, times):
    """os.replace as on Windows while GET /drafts reads the same file: PermissionError [WinError 32] `times` times."""
    real, calls = os.replace, []

    def replace(src, dst):
        calls.append(src)
        if len(calls) <= times:
            raise PermissionError(13, "The process cannot access the file because it is being used by another process")
        return real(src, dst)

    monkeypatch.setattr(portable, "WINDOWS", True)
    monkeypatch.setattr(portable.time, "sleep", lambda seconds: None)
    monkeypatch.setattr(os, "replace", replace)
    return calls


def test_delete_waits_out_a_reader_of_the_draft_file(tmp_path, monkeypatch):
    saved = save(tmp_path, ID1)
    calls = _sharing_violation(monkeypatch, 2)
    drafts.remove_owned(tmp_path, ID1, vault=VAULT, updated=saved["updated"])
    assert len(calls) == 3 and pending(tmp_path) == []


def test_a_lasting_sharing_violation_still_surfaces(tmp_path, monkeypatch):
    saved = save(tmp_path, ID1)
    calls = _sharing_violation(monkeypatch, 1000)
    with pytest.raises(PermissionError):
        drafts.remove_owned(tmp_path, ID1, vault=VAULT, updated=saved["updated"])
    assert len(calls) == len(portable.SHARING_PAUSES) + 1
    assert [d["id"] for d in pending(tmp_path)] == [ID1]
