"""What leaves the computer (specification 2026-12-23-amemo-record-versions-design, «Что уходит на сервер»; plan,
decision 8; review of parts 1 and 4, chapter «outgoing»): one function builds the body for the preview and for every
road that sends; import path and vault never leave, and publishing writes no local revision — the own record stays
as it is and only the body on the wire differs; private records, records about people and <private> marks are
refused also when chosen directly; new tags, files, links and mentions of personal records are listed; the click
carries the digest of the preview, and a text changed since then moves nothing."""
import json
import uuid

import pytest

from amemo import link_review, outgoing, records, sync
from amemo.ids import uuid7
from sync_support import doc, publish, upload
from sync_support import outgoing as traffic

pytest_plugins = ["test_team_service", "sync_support"]

IMPORTED = {"import_source": "obsidian", "import_path": "Дом/Секретная папка/Заметка.md",
            "import_vault": "Личное хранилище", "import_hash": "sha256:" + "0" * 64}
SECRET = "SECRET-7731"
MARKED = f"<private>{SECRET}</private>"
SECRET_IMPORT = {"import_source": "obsidian", "import_path": f"{SECRET}/Заметка.md", "import_vault": SECRET,
                 "import_url": f"https://{SECRET}.example.org/note", "import_author": SECRET}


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


def own_rows(conn, rid) -> list:
    """Every revision row of a record, except origin_hash (it is written once, when the body leaves)."""
    return [r[0] for r in conn.execute(
        "SELECT (to_jsonb(r) - 'origin_hash')::text FROM atom_revision r WHERE r.atom_id = %s ORDER BY n", (rid,))]


def unit_reason(conn, rid) -> str | None:
    row = conn.execute("SELECT state, reason FROM sync_outbox WHERE %s = ANY(records) ORDER BY created_at DESC",
                       (rid,)).fetchone()
    return row and row[0] == "rejected" and row[1]["issues"][0]["code"]


# --- one body for the preview and the sending; the own record stays as it is ---

def test_send_preview_equals_the_wire_body(two, monkeypatch):
    a = two["a"]
    rid = personal(a, doc("Узел крепления", provenance=IMPORTED, tags=["узлы"]))
    before = own_rows(a.conn, rid)
    preview = sync.publish_preview(a.conn, "team", [f"atm:{rid}"])
    [item] = preview["outgoing"]
    assert item["record"] == f"atm:{rid}" and item["refused"] == []
    sent = recorder(a, monkeypatch)
    sync.publish(a.conn, "team", [f"atm:{rid}"], with_links=False, agent=a.agent, digest=preview["digest"])
    a.exchange()
    [wire] = pushed(sent)
    assert wire["id"] == str(rid)
    assert wire["payload"] == item["body"]
    assert outgoing.item_digest(wire["payload"], item["links"], item["files"]) == item["digest"]
    # the server holds exactly the shown text; the own row is unchanged (import fields, one revision), and the hash
    # of what left is kept beside it, so the revision that comes back is the same revision
    server, server_hash = two["server"].execute("SELECT payload, content_hash FROM atom_current WHERE atom_id = %s",
                                                (rid,)).fetchone()
    assert server == item["body"]
    assert own_rows(a.conn, rid) == before
    [(payload, origin_hash)] = a.conn.execute("SELECT payload, origin_hash FROM atom_revision WHERE atom_id = %s",
                                              (rid,)).fetchall()
    assert payload["provenance"]["import_path"] == IMPORTED["import_path"]
    assert origin_hash == server_hash


def test_there_and_back_changes_nothing_here(two):
    """The server returns the published revision with the same id and the hash of what left: a complete read from
    position 0 applies it as the same revision — nothing set aside, nothing written."""
    a, b = two["a"], two["b"]
    rid = personal(a, doc("Туда и обратно", provenance=IMPORTED))
    publish(a, [rid])
    a.exchange()
    before = own_rows(a.conn, rid)
    a.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL WHERE name = 'team'")
    a.exchange()
    assert sync.get(a.conn, "team").state == "in_sync"
    assert sync.summary(a.conn, a.crystal)["parked"] == 0
    assert own_rows(a.conn, rid) == before
    b.exchange()
    assert "provenance" not in b.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                              (rid,)).fetchone()[0]


def test_a_note_catalyst_corrected_or_split_is_published_as_the_word_of_its_person(two, monkeypatch):
    """The server takes the basis «author» only from a person (basis_author_model): a request Catalyst carried out, a
    letter he corrected, a kind he changed and a part he cut out do not close the way out. A text of a program leaves
    as the program's."""
    from amemo import authorship, derived
    a, server = two["a"], two["server"]
    body = {"kind": "note", "label": {"ru": "Насос"}, "summary_plain": {"ru": "О насосе"}, "basis": "author",
            "body": {"ru": "Насос шмит ночью. Клапан течёт утром."}}
    note = personal(a, {**body, "body": {"ru": body["body"]["ru"] + " Каталист, найди похожее."}})
    records.commit(a.conn, [records.Item("atom", body, note)], agent=authorship.KEEPER_AGENT,
                   check_report={"format": authorship.REQUEST_REPORT})
    right = {**body, "body": {"ru": "Насос шумит ночью. Клапан течёт утром."}}
    records.commit(a.conn, [records.Item("atom", right, note)], agent="model:claude-opus-5-5")
    records.commit(a.conn, [records.Item("atom", {**right, "kind": "question"}, note)], agent="model:amemo-enrichment")
    text = link_review.revision_text(right)
    parts = [{"start": text.index(said), "end": text.index(said) + len(said)}
             for said in ("Насос шумит ночью.", "Клапан течёт утром.")]
    monkeypatch.setattr(derived, "_person", lambda agent: agent)         # as enrichment._apply_split writes the parts
    derived.split_apply(a.conn, f"atm:{note}", parts, agent="model:amemo-enrichment", revision=4)
    cut = [r[0] for r in a.conn.execute("SELECT atom_id FROM derived_part ORDER BY position").fetchall()]
    program = personal(a, {**body, "label": {"ru": "Кабель"}, "body": {"ru": "Кабель лежит в лотке."},
                           "basis": "assumed"}, agent="model:claude")
    publish(a, [note, *cut, program])
    a.exchange()
    assert sync.summary(a.conn, a.crystal)["rejected"] == 0
    wrote = dict(server.execute("SELECT r.atom_id, c.agent FROM atom_current r JOIN changeset c "
                                "ON c.id = r.changeset_id WHERE r.atom_id = ANY(%s)",
                                ([note, *cut, program],)).fetchall())
    assert wrote == {**dict.fromkeys([note, *cut], a.agent), program: "model:claude.alex"}
    assert server.execute("SELECT payload->'body'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (note,)).fetchone()[0] == right["body"]["ru"]


def test_publishing_an_imported_note_then_importing_again_writes_no_second_record(two, tmp_path):
    """Review outgoing-1: the repeated import of the same folder finds the published note as «away», also after a
    member's edit has come back without import fields."""
    from amemo.migrate import obsidian, writer

    a, b = two["a"], two["b"]
    vault = tmp_path / "Сад"
    vault.mkdir()
    (vault / "Справочник.md").write_text("# Справочник\n\nНагрузки на узел.\n", encoding="utf-8")
    (vault / "Остаётся.md").write_text("# Остаётся\n\nЛичная заметка.\n", encoding="utf-8")
    writer.write(a.conn, a.store, a.docs, obsidian.read(vault), crystal=a.personal, agent=a.agent)
    note = a.conn.execute("SELECT atom_id FROM atom_current WHERE payload->'provenance'->>'import_path' = "
                          "'Справочник.md'").fetchone()[0]
    publish(a, [note])
    a.exchange()
    b.exchange()
    current, n = b.conn.execute("SELECT payload, n FROM atom_current WHERE atom_id = %s", (note,)).fetchone()
    b.write(records=[(note, n, {**current, "body": {"ru": "Нагрузки на узел, правка Беллы."}})])
    a.exchange()
    assert "provenance" not in a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                              (note,)).fetchone()[0]
    again = writer.write(a.conn, a.store, a.docs, obsidian.read(vault), crystal=a.personal, agent=a.agent)
    assert again["counts"]["atoms"] == 0, again
    assert {s["path"]: s["code"] for s in again["skipped"]}.get("Справочник.md") == "away", again
    same = a.conn.execute("SELECT count(*) FROM atom a WHERE EXISTS (SELECT 1 FROM atom_revision r WHERE "
                          "r.atom_id = a.id AND r.payload->'provenance'->>'import_path' = 'Справочник.md')").fetchone()
    assert same[0] == 1


def test_publishing_keeps_the_links_and_sends_them_as_shown(two, monkeypatch):
    """Review outgoing-2 and -4: no new revision, so no link is retired; the link leaves with its note exactly as
    the preview listed it."""
    a = two["a"]
    target = personal(a, doc("Цель", provenance=IMPORTED))
    source = personal(a, doc("Источник", provenance=IMPORTED))
    records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{source}", "dst": f"atm:{target}",
                                 "note": {"ru": "по расчёту"}}], agent=a.agent)
    preview = sync.publish_preview(a.conn, "team", [f"atm:{source}"])
    [shown] = [i for i in preview["outgoing"] if i["record"] == f"atm:{source}"][0]["links"]
    sent = recorder(a, monkeypatch)
    publish(a, [source], with_links=True)
    a.exchange()
    live = a.conn.execute("SELECT count(*) FROM link WHERE src_atom = %s AND retired_at IS NULL",
                          (source,)).fetchone()[0]
    assert live == 1
    assert [r[0] for r in a.conn.execute("SELECT count(*) FROM atom_revision WHERE atom_id = ANY(%s) "
                                         "GROUP BY atom_id", ([source, target],))] == [1, 1]
    [link] = [link for _, path, body in sent if path.endswith("/sync/push") and body
              for u in body["units"] for link in u["links"]]
    assert {k: link[k] for k in ("rel", "note", "qualifiers", "confidence")} == \
        {k: shown[k] for k in ("rel", "note", "qualifiers", "confidence")}
    assert link["dst"] == shown["target"]


@pytest.mark.parametrize("status", ["deprecated", "rejected"])
def test_a_machine_link_that_rests_takes_nothing_along(two, status):
    """A link found by review rests while its end is put away or refuted: no screen shows it, so a publication neither
    asks about that end nor sends the link, also when the end is back later."""
    a = two["a"]
    target, source = personal(a, doc("Цель")), personal(a, doc("Источник"))
    link = records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{source}", "dst": f"atm:{target}"}],
                          agent=link_review.PUBLISHER).links[0]
    assert [m["ref"] for m in sync.publish_preview(a.conn, "team", [f"atm:{source}"])["missing"]] == [f"atm:{target}"]
    records.set_status(a.conn, "atom", target, status, agent=a.agent)
    preview = sync.publish_preview(a.conn, "team", [f"atm:{source}"])
    assert (preview["missing"], preview["chain"], preview["home_links"]) == ([], [], [])
    assert [i["links"] for i in preview["outgoing"]] == [[]]
    publish(a, [source])
    assert crystal_of(a.conn, source) == a.crystal and crystal_of(a.conn, target) != a.crystal
    assert sync.links_home(a.conn, a.crystal) == {link}
    a.exchange()
    records.set_status(a.conn, "atom", target, "needs_review", agent=a.agent)
    a.exchange()
    assert two["server"].execute("SELECT count(*) FROM link WHERE src_atom = %s", (source,)).fetchone()[0] == 0


def test_publishing_keeps_the_author_of_the_text(two):
    """Publishing writes no revision: a model's note leaves as the model's, not the person's."""
    a = two["a"]
    rid = personal(a, doc("Заметка модели", provenance=IMPORTED), agent="model:claude")
    publish(a, [rid])
    agents = [r[0] for r in a.conn.execute(
        "SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id WHERE r.atom_id = %s "
        "ORDER BY r.n", (rid,))]
    assert agents == ["model:claude"]
    sync.queue_units(a.conn, sync.get(a.conn, "team"))
    queued = a.conn.execute("SELECT agent FROM sync_outbox WHERE %s = ANY(records)", (rid,)).fetchall()
    assert queued == [("model:claude",)]


def test_import_path_and_vault_never_leave(two, monkeypatch):
    a, b = two["a"], two["b"]
    rid = personal(a, doc("Заметка из Obsidian", provenance={**IMPORTED, "origin_base": str(a.personal)}))
    preview = sync.publish_preview(a.conn, "team", [f"atm:{rid}"])
    assert set(preview["outgoing"][0]["removed"]) == {"provenance.import_source", "provenance.import_path",
                                                      "provenance.import_vault", "provenance.import_hash",
                                                      "provenance.origin_base"}
    sent = recorder(a, monkeypatch)
    publish(a, [rid])
    a.exchange()
    text = json.dumps([body for _, _, body in sent], ensure_ascii=False)
    for secret in ("Секретная папка", "Личное хранилище", "import_path", "import_vault", "origin_base"):
        assert secret not in text
    b.exchange()
    seen = b.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert "provenance" not in seen
    # at home the record is as it was: one revision, still with the path
    mine = a.conn.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()
    assert mine[0] == 1 and mine[1]["provenance"]["import_path"] == IMPORTED["import_path"]


# --- every road that sends uses the same function (review outgoing-5, -6) ---

def test_a_secret_never_leaves_on_any_road(two):
    """Every request a sends is recorded (sync_support.AppTransport.sent). A secret marker sits in each kind of
    private field — import fields, a <private> mark in a text, a link note, a review note, a private record — and
    goes along every road: the first push of a published note, a unit of an older version, a forwarded edit, a
    forwarded decision, a revision the server lost. It never appears in the traffic."""
    from amemo import api

    a = two["a"]
    # 1. the first push of a published imported note
    published = personal(a, doc("Опубликованная", provenance=SECRET_IMPORT))
    publish(a, [published])
    # 2. a record of the cloud crystal queued by an older version, with its import fields
    with sync.local_writes(a.conn):
        older = records.commit(a.conn, [records.Item("atom", doc("Из старой версии", provenance=SECRET_IMPORT))],
                               agent=a.agent, crystal=a.crystal).revisions[0].record_id
    # 3. a private record written straight into the cloud crystal, and a machine link whose note holds a mark
    hidden = uuid.UUID(a.write(doc(f"Личное {SECRET}", scope={"visibility": "private"}))["records"][0]["record_id"])
    linked = uuid.UUID(a.write(doc("Со связью"))["records"][0]["record_id"])
    with sync.local_writes(a.conn):
        records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{linked}", "dst": f"atm:{published}",
                                     "note": {"ru": f"Заметка {MARKED}"}}], agent="model:claude")
    a.exchange()
    assert unit_reason(a.conn, hidden) == "private_record"
    assert two["server"].execute("SELECT 1 FROM atom WHERE id = %s", (hidden,)).fetchone() is None
    assert two["server"].execute("SELECT payload FROM atom_current WHERE atom_id = %s", (older,)).fetchone()[0] \
        == doc("Из старой версии")
    rejected = a.conn.execute("SELECT reason->'issues'->0->>'code' FROM sync_outbox WHERE state = 'rejected' "
                              "AND links <> '{}'").fetchall()
    assert rejected == [("private_mark",)]
    # 4. a forwarded edit of a record the server knows: a mark in the text and import fields
    current, n = a.conn.execute("SELECT payload, n FROM atom_current WHERE atom_id = %s", (published,)).fetchone()
    done = a.write(records=[(published, n, {**current, "body": {"ru": f"Видно {MARKED} и дальше"}})])
    assert any(w["code"] == "private_removed" for w in done.get("warnings") or []), done
    on_server = two["server"].execute("SELECT payload FROM atom_current WHERE atom_id = %s", (published,)).fetchone()
    assert on_server[0]["body"] == {"ru": "Видно  и дальше"} and "provenance" not in on_server[0]
    # 5. a forwarded decision whose note holds a mark (the server does not know the made-up item: the body left)
    remote = sync.get(a.conn, "team")
    with pytest.raises(sync.SyncError):
        sync.forward(a.conn, remote, "POST", f"/api/v1/review/items/{uuid7()}/resolve",
                     {"outcome": "confirmed", "note": f"Причина {MARKED}"}, agent=a.agent)
    # 6. a revision the server lost, sent again: its import fields stay here
    a.exchange()
    with sync.applying(a.conn, a.crystal):
        lost = records.commit(a.conn, [records.Item("atom", doc("Потеряно сервером", provenance=SECRET_IMPORT),
                                                    older, checkpoint=True)], agent=a.agent).revisions[0].revision_id
        a.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                       "FROM remote", (lost,))
    sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert two["server"].execute("SELECT payload FROM atom_revision WHERE id = %s", (lost,)).fetchone()[0] \
        == doc("Потеряно сервером")
    # 7. a private record of the cloud crystal edited through the server: refused, nothing leaves
    with pytest.raises(sync.SyncError) as e:
        api.submit(a.conn, a.store, a.docs, agent=a.agent, proposals=[{
            "target": "atom", "record_id": str(published), "base_revision": n + 1,
            "payload": {**current, "scope": {"visibility": "private"}, "body": {"ru": SECRET}}}])
    assert e.value.code == "private_record"
    assert SECRET not in traffic(a)


@pytest.mark.parametrize("kind, payload", [
    ("private_record", doc("Личное", scope={"visibility": "private"})),
    ("person_record", {"kind": "person", "label": {"ru": "Анна Петрова"}}),
])
def test_a_unit_of_an_older_version_that_may_not_leave_is_refused_here(two, kind, payload):
    """A record published by an older version (moved without the outgoing check) and not sent yet: the sending
    refuses it with the reason, and nothing of it reaches the server."""
    from amemo import crystals

    a = two["a"]
    rid = personal(a, payload)
    with sync.local_writes(a.conn):
        crystals.move(a.conn, a.crystal, [f"atm:{rid}"], agent=a.agent)
    a.exchange()
    assert unit_reason(a.conn, rid) == kind
    assert two["server"].execute("SELECT 1 FROM atom WHERE id = %s", (rid,)).fetchone() is None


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
        sync.publish(a.conn, "team", [f"atm:{rid}"], with_links=False, agent=a.agent, digest=preview["digest"])
    assert e.value.code == kind and e.value.status == 409
    assert crystal_of(a.conn, rid) == home
    a.exchange()
    assert pushed(sent) == []


def test_a_link_note_with_a_private_mark_refuses_the_publishing(two):
    a = two["a"]
    target = personal(a, doc("Цель"))
    source = personal(a, doc("Источник"))
    records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{source}", "dst": f"atm:{target}",
                                 "note": {"ru": f"спросить {MARKED}"}}], agent=a.agent)
    preview = sync.publish_preview(a.conn, "team", [f"atm:{source}"])
    assert "private_mark" in [i for i in preview["outgoing"] if i["record"] == f"atm:{source}"][0]["refused"]
    with pytest.raises(sync.SyncError) as e:
        sync.publish(a.conn, "team", [f"atm:{source}"], with_links=True, agent=a.agent,
                     digest=preview["digest_with_links"])
    assert e.value.code == "private_mark"
    assert crystal_of(a.conn, source) != a.crystal and crystal_of(a.conn, target) != a.crystal


# --- the click carries the digest; a text changed since the preview moves nothing (review outgoing-3, -7) ---

def test_a_changed_text_after_the_preview_is_refused(two):
    a = two["a"]
    rid = personal(a, doc("Первый текст"))
    preview = sync.publish_preview(a.conn, "team", [f"atm:{rid}"])
    records.commit(a.conn, [records.Item("atom", doc("Изменённый текст"), rid)], agent=a.agent)
    with pytest.raises(sync.SyncError) as e:
        sync.publish(a.conn, "team", [f"atm:{rid}"], with_links=False, agent=a.agent, digest=preview["digest"])
    assert e.value.code == "version_moved"
    assert crystal_of(a.conn, rid) != a.crystal
    assert a.conn.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (rid,)).fetchone()[0] == 2


def test_a_changed_link_note_after_the_preview_is_refused(two):
    """The digest covers the links that leave: a note changed after the preview moves nothing."""
    a = two["a"]
    target = personal(a, doc("Цель"))
    source = personal(a, doc("Источник"))
    records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{source}", "dst": f"atm:{target}",
                                 "note": {"ru": "по расчёту"}}], agent=a.agent)
    preview = sync.publish_preview(a.conn, "team", [f"atm:{source}"])
    [link] = [i for i in preview["outgoing"] if i["record"] == f"atm:{source}"][0]["links"]
    assert (link["rel"], link["target"], link["note"]) == ("see_also", f"atm:{target}", {"ru": "по расчёту"})
    # after the preview, a new link with a note to a record that is already in the cloud crystal
    cloud = uuid.UUID(a.write(doc("Уже в облаке"))["records"][0]["record_id"])
    records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{source}", "dst": f"atm:{cloud}",
                                 "note": {"ru": "другая заметка"}}], agent=a.agent)
    with pytest.raises(sync.SyncError) as e:
        sync.publish(a.conn, "team", [f"atm:{source}"], with_links=True, agent=a.agent,
                     digest=preview["digest_with_links"])
    assert e.value.code == "version_moved"
    assert crystal_of(a.conn, source) != a.crystal and crystal_of(a.conn, target) != a.crystal


def test_publishing_without_the_digest_moves_nothing(two):
    a = two["a"]
    rid = personal(a, doc("Без предпросмотра"))
    for digest in (None, "", "sha256:" + "0" * 64):
        with pytest.raises(sync.SyncError) as e:
            sync.publish(a.conn, "team", [f"atm:{rid}"], with_links=False, agent=a.agent, digest=digest)
        assert e.value.code == "version_moved" and e.value.status == 409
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


# --- a record with a file is published whole, or not at all (review outgoing-8) ---

def test_a_record_with_an_attachment_is_published_whole(two):
    from amemo import objects

    a = two["a"]
    (a.docs / "Схема.md").write_text("# Схема\n\nУзел A.\n", encoding="utf-8")
    obj = objects.ingest(a.conn, a.store, a.docs, "Схема.md", agent=a.agent)
    rid = personal(a, doc("С картинкой", provenance=IMPORTED,
                          attachments=[{"object": f"obj:{obj.object_id}", "object_version": obj.n}]))
    publish(a, [rid])
    a.exchange()
    assert unit_reason(a.conn, rid) in (None, False)
    assert two["server"].execute("SELECT 1 FROM atom WHERE id = %s", (rid,)).fetchone() is not None
    assert two["server"].execute("SELECT 1 FROM object WHERE id = %s", (obj.object_id,)).fetchone() is not None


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
    assert built["mentions_total"] == 2
    assert built["refused"] == []                     # a mention in the text is shown, not refused


def test_mentions_by_another_name_and_by_at_name_and_how_many_more(two):
    """Review outgoing-9: [[Аня]] and @Аня name the record «Анна Петрова» by its other name; a long list is cut at
    MENTIONS_MAX and says how many there are."""
    a = two["a"]
    anna = personal(a, {**doc("Анна Петрова"), "aliases": ["Аня"]})
    at = personal(a, doc("Бюджет"))
    built = outgoing.build(a.conn, personal(a, doc("Встреча", body={"ru": "Обсудить с [[Аня]] и @Бюджет."})),
                           crystal=a.crystal)
    assert {m["ref"] for m in built["mentions"]} == {f"atm:{anna}", f"atm:{at}"}
    many = [personal(a, doc(f"Заметка {i}")) for i in range(outgoing.MENTIONS_MAX + 3)]
    index = personal(a, doc("Оглавление", body={"ru": " ".join(f"atm:{m}" for m in many)}))
    built = outgoing.build(a.conn, index, crystal=a.crystal)
    assert len(built["mentions"]) == outgoing.MENTIONS_MAX
    assert built["mentions_total"] == outgoing.MENTIONS_MAX + 3


def test_file_names_are_listed(two, tmp_path):
    from amemo import objects
    a = two["a"]
    (a.docs / "Смета.md").write_text("# Смета\n\nИтого 5 000.\n", encoding="utf-8")
    obj = objects.ingest(a.conn, a.store, a.docs, "Смета.md", agent=a.agent)
    rid = personal(a, doc("С файлом", attachments=[{"object": f"obj:{obj.object_id}", "object_version": obj.n}]))
    built = outgoing.build(a.conn, rid, crystal=a.crystal)
    assert [f["name"] for f in built["files"]] == ["Смета.md"]
    assert set(built["files"][0]) == {"object", *outgoing.OBJECT_FIELDS, "digests", "send"}   # send: the choice of lit-29


def test_the_digest_is_the_same_for_the_same_text():
    body, removed = outgoing.clean(doc("Текст", provenance=IMPORTED))
    assert removed and "provenance" not in body
    again, _ = outgoing.clean(doc("Текст"))
    assert outgoing.body_digest(body) == outgoing.body_digest(again)
    items = [{"record": uuid.UUID(int=2), "digest": "b"}, {"record": uuid.UUID(int=1), "digest": "a"}]
    assert outgoing.batch_digest(items) == outgoing.batch_digest(list(reversed(items)))
    with pytest.raises(outgoing.Refused) as e:
        outgoing.require_digest("sha256:nope", items)
    assert e.value.code == "version_moved"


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


# --- a version already in the cloud crystal (review 2: exchange-1, -3, -4, life-2, -4, -11, privacy-1, -2) ---
# one rule answers «the other end is already there» (sync_ids.held): the preview, the refusals, publish and the
# sending ask it the same way

def twin(member, record_id):
    row = member.conn.execute("SELECT id FROM atom WHERE crystal = %s AND origin = %s",
                              (member.crystal, record_id)).fetchone()
    return row[0] if row else None


def uploaded(two, tmp_path, member, *record_ids) -> None:
    """Own records go to the server as a bundle with their files (ids kept), then the copy brings their versions
    beside them."""
    upload(member, two["server"], two["world"]["admin"]["agent"], tmp_path, list(record_ids), with_files=True)
    member.exchange()
    assert all(twin(member, r) is not None for r in record_ids)


def units_sent(member) -> list[dict]:
    return [u for r in member.transport.sent if r["path"].endswith("/sync/push") and r["json"]
            for u in r["json"]["units"]]


def _key(value) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)


def test_a_link_note_to_a_record_whose_version_is_there_is_shown_and_under_the_digest(two, tmp_path):
    """exchange-1, life-2, privacy-1: the link and its note are in the preview, a link added after it moves nothing,
    and what leaves is exactly what was shown, to the wire id of the version there."""
    b = two["b"]
    p = personal(b, doc("Уже на сервере"))
    uploaded(two, tmp_path, b, p)
    r = personal(b, doc("Новая заметка"))
    records.commit(b.conn, [], [{"rel": "see_also", "src": f"atm:{r}", "dst": f"atm:{p}",
                                 "note": {"ru": "мои сомнения"}}], agent=b.agent)
    preview = sync.publish_preview(b.conn, "team", [f"atm:{r}"])
    assert preview["missing"] == [] and preview["chain"] == []
    [item] = preview["outgoing"]
    assert item["refused"] == []
    assert [(link["target"], link["note"]) for link in item["links"]] == [(f"atm:{p}", {"ru": "мои сомнения"})]
    other = personal(b, doc("Вторая"))
    uploaded(two, tmp_path, b, other)
    records.commit(b.conn, [], [{"rel": "see_also", "src": f"atm:{r}", "dst": f"atm:{other}",
                                 "note": {"ru": "не видно в предпросмотре"}}], agent=b.agent)
    with pytest.raises(sync.SyncError) as e:
        sync.publish(b.conn, "team", [f"atm:{r}"], with_links=False, agent=b.agent, digest=preview["digest"])
    assert e.value.code == "version_moved"
    assert crystal_of(b.conn, r) != b.crystal
    preview = sync.publish_preview(b.conn, "team", [f"atm:{r}"])
    [item] = preview["outgoing"]
    b.transport.sent.clear()
    sync.publish(b.conn, "team", [f"atm:{r}"], with_links=False, agent=b.agent, digest=preview["digest"])
    b.exchange()
    sent = sorted((link["dst"], link["note"]["ru"]) for u in units_sent(b) for link in u["links"])
    assert sent == sorted((link["target"], link["note"]["ru"]) for link in item["links"])
    assert sent == sorted([(f"atm:{other}", "не видно в предпросмотре"), (f"atm:{p}", "мои сомнения")])
    assert sorted(r_[0] for r_ in two["server"].execute("SELECT dst_atom FROM link WHERE src_atom = %s",
                                                         (r,)).fetchall()) == sorted([p, other])


def test_publish_compares_the_sending_with_the_preview(two, tmp_path, monkeypatch):
    """Before the move, publish builds what the sending will build: a link the preview did not list (here the
    preview is made to forget it) refuses, and nothing moves."""
    b = two["b"]
    p = personal(b, doc("Уже на сервере"))
    uploaded(two, tmp_path, b, p)
    r = personal(b, doc("Со связью"))
    records.commit(b.conn, [], [{"rel": "see_also", "src": f"atm:{r}", "dst": f"atm:{p}",
                                 "note": {"ru": "тайная заметка"}}], agent=b.agent)
    monkeypatch.setattr(outgoing, "links_of", lambda *a, **kw: [])
    preview = sync.publish_preview(b.conn, "team", [f"atm:{r}"])
    with pytest.raises(sync.SyncError) as e:
        sync.publish(b.conn, "team", [f"atm:{r}"], with_links=False, agent=b.agent, digest=preview["digest"])
    assert e.value.code == "version_moved" and "links" in str(e.value)
    assert crystal_of(b.conn, r) != b.crystal
    b.exchange()
    assert "тайная заметка" not in traffic(b)


@pytest.mark.parametrize("field", ["about", "derived_from", "scope.project"])
def test_a_chain_with_a_twin_needs_no_publishing(two, tmp_path, field):
    """exchange-3, life-4, privacy-2: a structured reference to an own record whose version is there counts as
    published: nothing missing, nothing refused, and the record leaves with the reference to that wire id."""
    b = two["b"]
    p = personal(b, {"kind": "project", "label": {"ru": "Проект"}} if field == "scope.project" else doc("Основа"))
    uploaded(two, tmp_path, b, p)
    ref = f"atm:{p}"
    extra = {"scope": {"project": ref}} if field == "scope.project" else {field: [ref]}
    r = personal(b, doc("Ссылается", **extra))
    preview = sync.publish_preview(b.conn, "team", [f"atm:{r}"])
    assert preview["missing"] == [] and preview["chain"] == []
    [item] = preview["outgoing"]
    assert item["refused"] == [] and item["references"] == []
    assert outgoing.build(b.conn, r, crystal=b.crystal)["refused"] == []
    sync.publish(b.conn, "team", [f"atm:{r}"], with_links=False, agent=b.agent, digest=preview["digest"])
    b.exchange()
    assert unit_reason(b.conn, r) in (None, False)
    payload = two["server"].execute("SELECT payload FROM atom_current WHERE atom_id = %s", (r,)).fetchone()[0]
    assert payload == item["body"] and ref in json.dumps(payload)


def test_two_records_cite_one_file_and_the_second_is_published_after_the_first_was_uploaded(two, tmp_path):
    """exchange-4: the file id is on the server already; the same digest leaves under that id, another version of
    the file is refused with a sentence that names it."""
    from amemo import objects

    b = two["b"]
    (b.docs / "Расчёт.md").write_text("# Расчёт\n\nНагрузка 5 кН.\n", encoding="utf-8")
    obj = objects.ingest(b.conn, b.store, b.docs, "Расчёт.md", agent=b.agent)
    cites = {"sources": [{"object": f"obj:{obj.object_id}", "object_version": obj.n, "digest": obj.digest,
                          "quote": "Нагрузка 5 кН."}]}
    first = personal(b, doc("Первая", **cites))
    second = personal(b, doc("Вторая", **cites))
    uploaded(two, tmp_path, b, first)
    # the copy holds the server's file as an object of its own with the wire id of the own file
    assert b.conn.execute("SELECT 1 FROM sync_object WHERE wire = %s", (obj.object_id,)).fetchone() is not None
    publish(b, [second])
    b.exchange()
    assert unit_reason(b.conn, second) in (None, False)
    assert two["server"].execute("SELECT payload->'sources'->0->>'object' FROM atom_current WHERE atom_id = %s",
                                 (second,)).fetchone()[0] == f"obj:{obj.object_id}"
    # another content of the same file: the server keeps its own version, so this one cannot leave
    (b.docs / "Расчёт.md").write_text("# Расчёт\n\nНагрузка 7 кН.\n", encoding="utf-8")
    newer = objects.ingest(b.conn, b.store, b.docs, "Расчёт.md", agent=b.agent)
    assert newer.object_id == obj.object_id and newer.n != obj.n
    third = personal(b, doc("Третья", sources=[{"object": f"obj:{obj.object_id}", "object_version": newer.n,
                                                "digest": newer.digest, "quote": "Нагрузка 7 кН."}]))
    with pytest.raises(sync.SyncError) as e:
        publish(b, [third])
    assert e.value.code == "personal_file" and "Расчёт.md" in str(e.value)
    assert crystal_of(b.conn, third) != b.crystal


@pytest.mark.parametrize("readable", [True, False])
def test_sending_lost_records_again_takes_their_files(two, monkeypatch, readable):
    """life-11: a record the server lost goes back with its file; when the file cannot be read here, a server with
    files_optional takes the record without the bytes (lit-29, c72bb214: a file not here does not hold a record)."""
    from amemo import objects

    a, server = two["a"], two["server"]
    a.exchange()
    (a.docs / "Чертёж.md").write_text("# Чертёж\n\nУзел Б.\n", encoding="utf-8")
    obj = objects.ingest(a.conn, a.store, a.docs, "Чертёж.md", agent=a.agent)
    a.conn.execute("INSERT INTO sync_object (object_id, remote, origin) SELECT %s, id, 'local' FROM remote",
                   (obj.object_id,))
    with sync.applying(a.conn, a.crystal):
        made = records.commit(a.conn, [records.Item("atom", doc("Потерял сервер", attachments=[
            {"object": f"obj:{obj.object_id}", "object_version": obj.n}]))], agent=a.agent, crystal=a.crystal)
        gone = made.revisions[0].record_id
        for ref, kind in ((gone, "atom"), (made.revisions[0].revision_id, "revision")):
            a.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, %s, false "
                           "FROM remote", (ref, kind))
    a.exchange()
    assert sync.summary(a.conn, a.crystal)["lost"] == 1
    if not readable:
        def unreadable(object_id, n):
            raise OSError("the store lost it")
        monkeypatch.setattr(a.store, "content", unreadable)
        (a.docs / "Чертёж.md").unlink()                # lit-1: the file lies in place, without a copy
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport, store=a.store)
    on_server = server.execute("SELECT 1 FROM atom WHERE id = %s", (gone,)).fetchone()
    if readable:
        assert done["resent"] == [f"atm:{gone}"] and done["failed"] == []
        assert on_server is not None
        assert server.execute("SELECT 1 FROM object WHERE id = %s", (obj.object_id,)).fetchone() is not None
    else:
        assert done["resent"] == [f"atm:{gone}"] and done["failed"] == [] and on_server is not None


@pytest.mark.parametrize("seed", [3, 17, 2026])
def test_what_leaves_is_exactly_what_the_preview_listed(two, tmp_path, seed):
    """The root of review 2: for random own records, links, files and twins, the requests recorded on the way out
    carry exactly the records, links (with notes) and files the preview listed — nothing more, nothing less."""
    import random

    from amemo import objects

    rng = random.Random(seed)
    b = two["b"]
    files = []
    for i in range(2):
        (b.docs / f"Файл {i}.md").write_text(f"# Файл {i}\n\nСодержимое {seed}-{i}.\n", encoding="utf-8")
        files.append(objects.ingest(b.conn, b.store, b.docs, f"Файл {i}.md", agent=b.agent))

    def cites() -> dict:
        some = [f for f in files if rng.random() < 0.4]
        return {"attachments": [{"object": f"obj:{f.object_id}", "object_version": f.n} for f in some]} if some else {}

    there = [personal(b, doc(f"На сервере {i}", **cites())) for i in range(rng.randint(1, 3))]
    uploaded(two, tmp_path, b, *there)
    cloud = [uuid.UUID(str(b.write(doc(f"В облаке {i}"))["records"][0]["record_id"]))
             for i in range(rng.randint(0, 2))]
    b.exchange()
    own: list = []
    for i in range(rng.randint(2, 5)):
        others = there + cloud + own
        about = [f"atm:{t}" for t in rng.sample(others, k=min(len(others), rng.randint(0, 2)))]
        own.append(personal(b, doc(f"Своя {i}", **({"about": about} if about else {}), **cites())))
    links, pairs = [], set()
    for src in own:
        for dst in rng.sample(there + cloud + own, k=rng.randint(0, 3)):
            if dst == src or frozenset((src, dst)) in pairs:
                continue
            pairs.add(frozenset((src, dst)))
            note = {"note": {"ru": f"заметка {rng.randint(0, 999)}"}} if rng.random() < 0.6 else {}
            links.append({"rel": "see_also", "src": f"atm:{src}", "dst": f"atm:{dst}", **note})
    if links:
        records.commit(b.conn, [], links, agent=b.agent)
    start = [f"atm:{r}" for r in rng.sample(own, k=rng.randint(1, len(own)))]
    preview = sync.publish_preview(b.conn, "team", start)
    items = preview["outgoing"]
    assert all(i["refused"] == [] for i in items), items
    b.transport.sent.clear()
    sync.publish(b.conn, "team", start, with_links=True, agent=b.agent, digest=preview["digest_with_links"])
    b.exchange()
    assert b.conn.execute("SELECT count(*) FROM sync_outbox WHERE state <> 'accepted'").fetchone()[0] == 0
    units = units_sent(b)
    assert sorted(_key([r["id"], r["payload"]]) for u in units for r in u["records"]) == \
        sorted(_key([i["record"].removeprefix("atm:"), i["body"]]) for i in items)
    assert sorted(_key([x["rel"], x["src"], x["dst"], x["note"], x["qualifiers"], x["confidence"]])
                  for u in units for x in u["links"]) == \
        sorted(_key([x["rel"], i["record"], x["target"], x["note"], x["qualifiers"], x["confidence"]])
               for i in items for x in i["links"])
    assert {o["id"] for u in units for o in u["objects"]} == \
        {f["object"].removeprefix("obj:") for i in items for f in i["files"]}


def test_a_changed_file_asks_about_the_own_record_and_leaves_the_published_one(two):
    """A local new version of a file puts the question «файл изменился» on own records only: a published record
    cites the version its server holds, the question is the server's, and the ingest is not rolled back."""
    from amemo import objects

    b = two["b"]
    (b.docs / "Опора.md").write_text("# Опора\n\nШаг 3 м.\n", encoding="utf-8")
    obj = objects.ingest(b.conn, b.store, b.docs, "Опора.md", agent=b.agent)
    cites = {"sources": [{"object": f"obj:{obj.object_id}", "object_version": obj.n, "digest": obj.digest,
                          "quote": "Шаг 3 м."}]}
    mine = personal(b, doc("Своя", **cites))
    shared = personal(b, doc("Опубликованная", **cites))
    publish(b, [shared])
    b.exchange()
    assert crystal_of(b.conn, shared) == b.crystal
    (b.docs / "Опора.md").write_text("# Опора\n\nШаг 4 м.\n", encoding="utf-8")
    newer = objects.ingest(b.conn, b.store, b.docs, "Опора.md", agent=b.agent)
    assert newer.n > obj.n
    asked = {r[0] for r in b.conn.execute("SELECT record_id FROM review_item WHERE reason = 'source_changed'")}
    assert mine in asked and shared not in asked
