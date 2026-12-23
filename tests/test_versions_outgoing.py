"""What leaves the computer (specification 2026-12-23-amemo-record-versions-design, «Что уходит на сервер»; plan,
decision 8): one function builds the body for the preview and for the sending; import path and vault never leave;
private records, records about people and <private> marks are refused also when chosen directly; new tags, files
and mentions of personal records are listed; the click carries the digest of the preview."""
import json
import uuid

import pytest

from amemo import outgoing, records, sync
from sync_support import doc

pytest_plugins = ["test_team_service", "sync_support"]

IMPORTED = {"import_source": "obsidian", "import_path": "Дом/Секретная папка/Заметка.md",
            "import_vault": "Личное хранилище", "import_hash": "sha256:" + "0" * 64}


def personal(a, payload, agent=None) -> uuid.UUID:
    """A record of the personal (main) crystal written past the check: so an import writes it."""
    made = records.commit(a.conn, [records.Item("atom", payload)], agent=agent or a.agent)
    return made.revisions[0].record_id


def recorder(a, monkeypatch) -> list[tuple[str, str, object]]:
    """Every request a sends: method, path and JSON body."""
    sent: list = []
    original = a.transport.request

    def request(method, path, **kw):
        sent.append((method, path, kw.get("json_body")))
        return original(method, path, **kw)
    monkeypatch.setattr(a.transport, "request", request)
    return sent


def pushed(sent) -> list[dict]:
    return [r for _, path, body in sent if path.endswith("/sync/push") and body
            for u in body["units"] for r in u["records"]]


def crystal_of(conn, rid):
    return conn.execute("SELECT crystal FROM atom WHERE id = %s", (rid,)).fetchone()[0]


# --- one body for the preview and the sending ---

def test_send_preview_equals_the_wire_body(two, monkeypatch):
    a = two["a"]
    rid = personal(a, doc("Узел крепления", provenance=IMPORTED, tags=["узлы"]))
    preview = sync.publish_preview(a.conn, "team", [f"atm:{rid}"])
    [item] = preview["outgoing"]
    assert item["record"] == f"atm:{rid}" and item["refused"] == []
    sent = recorder(a, monkeypatch)
    sync.publish(a.conn, "team", [f"atm:{rid}"], with_links=False, agent=a.agent, digest=preview["digest"])
    a.exchange()
    [wire] = pushed(sent)
    assert wire["id"] == str(rid)
    assert wire["payload"] == item["body"]
    assert outgoing.body_digest(wire["payload"]) == item["digest"]
    # the server holds exactly the shown text, and the local current revision is the same text
    server = two["server"].execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    local = a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert server == local == item["body"]


def test_import_path_and_vault_never_leave(two, monkeypatch):
    a, b = two["a"], two["b"]
    rid = personal(a, doc("Заметка из Obsidian", provenance={**IMPORTED, "origin_base": str(a.personal)}))
    preview = sync.publish_preview(a.conn, "team", [f"atm:{rid}"])
    assert set(preview["outgoing"][0]["removed"]) == {"provenance.import_source", "provenance.import_path",
                                                      "provenance.import_vault", "provenance.import_hash",
                                                      "provenance.origin_base"}
    sent = recorder(a, monkeypatch)
    sync.publish(a.conn, "team", [f"atm:{rid}"], with_links=False, agent=a.agent)
    a.exchange()
    traffic = json.dumps([body for _, _, body in sent], ensure_ascii=False)
    for secret in ("Секретная папка", "Личное хранилище", "import_path", "import_vault", "origin_base"):
        assert secret not in traffic
    b.exchange()
    seen = b.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert "provenance" not in seen
    # at home the earlier revision still holds the path: nothing of the own history is lost
    first = a.conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND n = 1", (rid,)).fetchone()[0]
    assert first["provenance"]["import_path"] == IMPORTED["import_path"]


def test_publishing_keeps_the_author_of_the_text(two):
    """The clean revision is written by the author of the text: a model's note does not become the person's."""
    a = two["a"]
    rid = personal(a, doc("Заметка модели", provenance=IMPORTED), agent="model:claude")
    sync.publish(a.conn, "team", [f"atm:{rid}"], with_links=False, agent=a.agent)
    agents = [r[0] for r in a.conn.execute(
        "SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id WHERE r.atom_id = %s "
        "ORDER BY r.n", (rid,))]
    assert agents == ["model:claude", "model:claude"]
    sync.queue_units(a.conn, sync.get(a.conn, "team"))
    queued = a.conn.execute("SELECT agent FROM sync_outbox WHERE %s = ANY(records)", (rid,)).fetchall()
    assert queued == [("model:claude",)]


# --- refused also when chosen directly ---

@pytest.mark.parametrize("kind, payload", [
    ("private_record", doc("Личное", scope={"visibility": "private"})),
    ("person_record", {"kind": "person", "label": {"ru": "Анна Петрова"}}),
    ("private_mark", doc("Заметка", summary_plain={"ru": "Видно <private>пароль 1234</private> и дальше"})),
])
def test_private_and_person_records_are_refused_when_chosen_directly(two, monkeypatch, kind, payload):
    a = two["a"]
    rid = personal(a, payload)
    home = crystal_of(a.conn, rid)
    preview = sync.publish_preview(a.conn, "team", [f"atm:{rid}"])
    assert kind in preview["outgoing"][0]["refused"]
    sent = recorder(a, monkeypatch)
    with pytest.raises(sync.SyncError) as e:
        sync.publish(a.conn, "team", [f"atm:{rid}"], with_links=False, agent=a.agent)
    assert e.value.code == kind and e.value.status == 409
    assert crystal_of(a.conn, rid) == home
    a.exchange()
    assert pushed(sent) == []


def test_a_changed_text_after_the_preview_is_refused(two):
    a = two["a"]
    rid = personal(a, doc("Первый текст"))
    preview = sync.publish_preview(a.conn, "team", [f"atm:{rid}"])
    records.commit(a.conn, [records.Item("atom", doc("Изменённый текст"), rid)], agent=a.agent)
    with pytest.raises(sync.SyncError) as e:
        sync.publish(a.conn, "team", [f"atm:{rid}"], with_links=False, agent=a.agent, digest=preview["digest"])
    assert e.value.code == "preview_changed"
    assert crystal_of(a.conn, rid) != a.crystal


def test_the_chain_digest_covers_the_chain(two):
    a = two["a"]
    target = personal(a, doc("Цель"))
    source = personal(a, doc("Источник", about=[f"atm:{target}"]))
    preview = sync.publish_preview(a.conn, "team", [f"atm:{source}"])
    [alone] = [i for i in preview["outgoing"] if i["record"] == f"atm:{source}"]
    assert alone["refused"] == [] and preview["digest"] != preview["digest_with_links"]
    with pytest.raises(sync.SyncError):
        sync.publish(a.conn, "team", [f"atm:{source}"], with_links=True, agent=a.agent, digest=preview["digest"])
    sync.publish(a.conn, "team", [f"atm:{source}"], with_links=True, agent=a.agent,
                 digest=preview["digest_with_links"])
    assert crystal_of(a.conn, source) == crystal_of(a.conn, target) == a.crystal


def test_a_structured_reference_to_a_personal_record_is_refused(two):
    a = two["a"]
    target = personal(a, doc("Личная цель"))
    source = personal(a, doc("Источник", about=[f"atm:{target}"]))
    built = outgoing.build(a.conn, source, crystal=a.crystal)
    assert built["refused"] == ["personal_reference"]
    assert built["references"] == [{"ref": f"atm:{target}", "label": "Личная цель"}]
    assert outgoing.build(a.conn, source, crystal=a.crystal, together=[target])["refused"] == []


# --- listed before sending ---

def test_new_tags_and_mentions_are_listed_before_sending(two):
    a = two["a"]
    a.write(doc("Уже в кристалле", tags=["общий"]))
    secret = personal(a, doc("Дневник Филиппа"))
    other = personal(a, doc("План отпуска"))
    rid = personal(a, doc("Отчёт", tags=["общий", "новый"],
                          body={"ru": f"См. [[Дневник Филиппа]] и [[Папка/План отпуска|план]], ещё atm:{secret}."}))
    built = outgoing.build(a.conn, rid, crystal=a.crystal)
    assert built["new_tags"] == ["новый"]
    assert {(m["ref"], m["how"]) for m in built["mentions"]} == {(f"atm:{secret}", "reference"),
                                                                 (f"atm:{other}", "title")}
    assert built["refused"] == []                     # a mention in the text is shown, not refused


def test_file_names_are_listed(two, tmp_path):
    from amemo import objects
    a = two["a"]
    (a.docs / "Смета.md").write_text("# Смета\n\nИтого 5 000.\n", encoding="utf-8")
    obj = objects.ingest(a.conn, a.store, a.docs, "Смета.md", agent=a.agent)
    rid = personal(a, doc("С файлом", attachments=[{"object": f"obj:{obj.object_id}", "object_version": obj.n}]))
    built = outgoing.build(a.conn, rid, crystal=a.crystal)
    assert [f["name"] for f in built["files"]] == ["Смета.md"]


def test_the_digest_is_the_same_for_the_same_text():
    body, removed = outgoing.clean(doc("Текст", provenance=IMPORTED))
    assert removed and "provenance" not in body
    again, _ = outgoing.clean(doc("Текст"))
    assert outgoing.body_digest(body) == outgoing.body_digest(again)
    items = [{"record": uuid.UUID(int=2), "digest": "b"}, {"record": uuid.UUID(int=1), "digest": "a"}]
    assert outgoing.batch_digest(items) == outgoing.batch_digest(list(reversed(items)))
    with pytest.raises(outgoing.Refused) as e:
        outgoing.require_digest("sha256:nope", items)
    assert e.value.code == "preview_changed"


# --- an older client with the new server ---

def test_old_client_new_server_receives_a_proposal_and_its_answer_merges(two):
    """Today's exchange code stands for an older client: the new fields of revision and review documents are read
    past, nothing is parked, and its plain «accept» merges on the server instead of replacing."""
    from amemo import api
    from amemo.ids import uuid7

    a, b, server = two["a"], two["b"], two["server"]
    made = a.write({"kind": "document", "label": {"ru": "Журнал"}, "body": {"ru": "Первая\nВторая"}})
    rid = uuid.UUID(str(made["records"][0]["record_id"]))
    a.exchange()
    b.exchange()
    first = server.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = 1", (rid,)).fetchone()[0]
    # Bella edits the main version; Alex proposes another line from revision 1
    b.write(records=[(rid, 1, {"kind": "document", "label": {"ru": "Журнал"}, "body": {"ru": "Первая\nВторая Беллы"}})])
    b.exchange()
    state = a.transport.request("GET", "/api/v1/sync/state").json()
    assert "propose" in state["features"]
    remote = sync.get(a.conn, "team")
    n = server.execute("SELECT max(n) + 1 FROM atom_revision WHERE atom_id = %s", (rid,)).fetchone()[0]
    unit = {"id": str(uuid7()), "records": [{
        "id": str(rid), "revision": str(uuid7()), "n": n, "propose": True, "parent": str(first),
        "payload": {"kind": "document", "label": {"ru": "Журнал"}, "body": {"ru": "Первая Алекса\nВторая"}}}]}
    answer = a.transport.request("POST", "/api/v1/sync/push", json_body={
        "format": "amem.sync/1", "base": str(remote.base), "crystal": str(remote.crystal), "units": [unit],
        **({"ontology": {k: state["ontology"][k] for k in ("digest", "generation")}} if state.get("ontology")
           else {})}).json()
    assert answer["units"][0]["state"] == "accepted", answer
    assert answer["units"][0]["records"][0]["review_state"] == "pending"
    b.exchange()
    assert sync.summary(b.conn, b.crystal)["parked"] == 0
    item = b.conn.execute("SELECT id FROM review_item WHERE record_id = %s AND reason = 'divergence' "
                          "AND state = 'queued'", (rid,)).fetchone()[0]
    api.review_resolve(b.conn, item, agent=b.agent, outcome="confirmed", store=b.store)
    body = server.execute("SELECT payload->'body'->>'ru' FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert body == "Первая Алекса\nВторая Беллы"
    b.exchange()
    assert b.conn.execute("SELECT payload->'body'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (rid,)).fetchone()[0] == body
