"""Синхронизация командного кристалла от начала до конца: сервер и два участника (три базы), транспорт, который
тест обрывает, повторяет и лишает ответа (план 2026-12-14-amemo-crystal-sync, раздел (f))."""
import uuid
from datetime import datetime, timedelta, timezone

import psycopg
import pytest

from amemo import api, records, sync, team
from amemo.ids import uuid7
from sync_support import doc, publish, snapshot

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def revisions(conn, record_id) -> list[tuple]:
    return conn.execute("SELECT id, n, payload->'label'->>'ru', review_state FROM atom_revision WHERE atom_id = %s "
                        "ORDER BY n", (record_id,)).fetchall()


def unsent(conn, crystal) -> int:
    return sync.summary(conn, crystal)["unsent"]


# --- основной путь ---

def test_a_record_of_one_member_reaches_the_other_with_its_id_author_and_history(two):
    a, b = two["a"], two["b"]
    made = a.write(doc("Узел крепления"))
    record_id = rid(made)
    assert unsent(a.conn, a.crystal) == 1                      # записано локально, ещё не отправлено
    a.exchange()
    assert unsent(a.conn, a.crystal) == 0
    b.exchange()
    assert revisions(b.conn, record_id) == revisions(a.conn, record_id)
    person = b.conn.execute("SELECT c.person FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                            "WHERE r.atom_id = %s", (record_id,)).fetchone()[0]
    assert str(person) == a.uid
    crystal = b.conn.execute("SELECT crystal FROM atom WHERE id = %s", (record_id,)).fetchone()[0]
    assert crystal == b.crystal


def test_the_same_batch_applied_twice_changes_nothing(two):
    a, b = two["a"], two["b"]
    a.write(doc("Один"), doc("Два"))
    a.exchange()
    remote = sync.get(b.conn, "team")
    batch = b.transport.request("GET", f"{V1}/sync/changes", params={"after": remote.cursor, "mark": str(remote.cursor_mark)}).json()
    sync.apply_batch(b.conn, remote, batch)
    once = snapshot(b.conn)
    b.conn.execute("UPDATE remote SET cursor = %s WHERE name = 'team'", (batch["after"],))
    assert sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch) > 0
    assert snapshot(b.conn) == once


def test_a_failure_inside_a_batch_rolls_back_rows_and_cursor(two):
    a, b = two["a"], two["b"]
    a.write(doc("Запись"))
    a.exchange()
    remote = sync.get(b.conn, "team")
    batch = b.transport.request("GET", f"{V1}/sync/changes", params={"after": remote.cursor, "mark": str(remote.cursor_mark)}).json()
    revision = next(d for d in batch["documents"] if d["type"] == "revision")
    bad = {**revision, "id": str(uuid7())}                                  # тот же номер ревизии другим id
    batch["documents"].append(bad)
    sync.apply_batch(b.conn, remote, batch)
    # документ, который нельзя применить, отложен целиком; остальное применено; отметка сдвинута
    parked = b.conn.execute("SELECT doc->>'id', reason FROM sync_parked").fetchall()
    assert [p[0] for p in parked] == [bad["id"]] and "another revision" in parked[0][1]
    assert b.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (revision["id"],)).fetchone()
    assert b.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (bad["id"],)).fetchone() is None
    assert sync.get(b.conn, "team").cursor == batch["next"]
    assert sync.summary(b.conn, b.crystal)["parked"] == 1


def test_push_answer_lost_then_resent_is_replayed(two):
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Ответ потерян")))
    a.transport.drop_answer = 1
    with pytest.raises(sync.SyncError):
        a.exchange()
    state = a.conn.execute("SELECT state FROM sync_outbox").fetchall()
    assert state == [("sent",)]
    assert server.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0] == 1
    a.exchange()
    assert a.conn.execute("SELECT state FROM sync_outbox").fetchall() == [("accepted",)]
    assert server.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0] == 1
    assert unsent(a.conn, a.crystal) == 0


def test_the_same_push_twice_creates_nothing_new(two):
    a, server = two["a"], two["server"]
    a.write(doc("Дважды"))
    a.transport.repeat = 1
    a.exchange()
    assert server.execute("SELECT count(*) FROM atom WHERE crystal = %s", (a.crystal,)).fetchone()[0] == 1
    assert server.execute("SELECT count(*) FROM changeset c WHERE EXISTS (SELECT 1 FROM atom_revision r "
                          "WHERE r.changeset_id = c.id)").fetchone()[0] == 1


def test_a_record_written_offline_is_sent_after_the_connection_returns(two):
    a, b = two["a"], two["b"]
    known = rid(a.write(doc("Известная")))
    a.exchange()
    a.transport.cut = True
    offline = rid(a.write(doc("Без сети")))
    with pytest.raises(sync.SyncError) as e:
        a.write(records=[(known, 1, doc("Правка без сети"))])
    assert e.value.code == "needs_connection"
    with pytest.raises(sync.SyncError):
        a.exchange()
    assert sync.get(a.conn, "team").state == "offline"
    a.transport.cut = False
    a.exchange()
    b.exchange()
    assert revisions(b.conn, offline)[0][2] == "Без сети"


# --- расхождение ---

def test_two_edits_of_one_revision_diverge_and_keep_both_texts(two):
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Исходный")))
    a.exchange()
    b.exchange()
    a.write(records=[(record_id, 1, doc("Правка Алекса"))])
    b.write(records=[(record_id, 1, doc("Правка Беллы"))])
    a.exchange()
    for member in (a, b):
        texts = revisions(member.conn, record_id)
        assert [(n, label, state) for _, n, label, state in texts] == [
            (1, "Исходный", "none"), (2, "Правка Алекса", "none"), (3, "Правка Беллы", "pending")]
        item = member.conn.execute("SELECT state FROM review_item WHERE record_id = %s AND reason = 'divergence'",
                                   (record_id,)).fetchone()
        assert item == ("queued",)
        assert sync.summary(member.conn, member.crystal)["diverged"] == 1
    item_id = a.conn.execute("SELECT id FROM review_item WHERE record_id = %s AND reason = 'divergence'",
                             (record_id,)).fetchone()[0]
    # both changed the title since 1: accepting is a merge, the place is chosen against the texts that were shown
    asked = None
    try:
        api.review_resolve(a.conn, item_id, agent=a.agent, outcome="confirmed", store=a.store)
    except sync.SyncError as e:
        asked = e
    place = asked.extra["places"][0]["path"] if asked is not None else ""
    assert asked.code == "merge_places" and place.startswith("label.ru")
    api.review_resolve(a.conn, item_id, agent=a.agent, outcome="confirmed", store=a.store,
                       choices={place: "cloud"},
                       shown={"main": asked.extra["main"], "proposal": asked.extra["proposal"],
                              "digest": asked.extra["digest"]})
    b.exchange()
    for member in (a, b):
        current = member.conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]
        assert current == 4
        texts = revisions(member.conn, record_id)
        assert texts[3][2:] == ("Правка Беллы", "none") and texts[2][2:] == ("Правка Беллы", "accepted")
        assert texts[1][2] == "Правка Алекса"


# --- отказы ---

def test_rejected_record_stays_with_reason_then_fixed_and_resent(two):
    a, b = two["a"], two["b"]
    bella = rid(b.write(doc("Ключ Беллы", key="kb14")))
    b.exchange()
    a.transport.cut = True
    mine = rid(a.write(doc("Ключ Алекса", key="kb14")))       # в копии ключа ещё нет — локально принято
    a.transport.cut = False
    a.exchange()
    # the key is taken off the unsent holder (its body keeps it) and the server's record applies in the same
    # exchange: its revision, its key and its search row are here, nothing is parked
    assert revisions(a.conn, bella)
    assert a.conn.execute("SELECT key FROM atom WHERE id = %s", (mine,)).fetchone()[0] is None
    assert a.conn.execute("SELECT key FROM atom WHERE id = %s", (bella,)).fetchone()[0] == "kb14"
    assert a.conn.execute("SELECT 1 FROM search_document WHERE record_id = %s", (bella,)).fetchone()
    assert a.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0
    reason = a.conn.execute("SELECT state, reason FROM sync_outbox WHERE %s = ANY(records)", (mine,)).fetchone()
    assert reason[0] == "rejected" and reason[1]["issues"]
    assert sync.summary(a.conn, a.crystal)["rejected"] == 1
    assert revisions(a.conn, mine)[0][2] == "Ключ Алекса"     # запись осталась у автора
    a.write(records=[(mine, 1, doc("Ключ Алекса", key="kb15"))])
    sync.resend(a.conn, "team", mine)
    a.exchange()
    assert unsent(a.conn, a.crystal) == 0
    b.exchange()
    assert revisions(b.conn, mine)[-1][2] == "Ключ Алекса"


def _parked(conn) -> list[str]:
    return [r[0] for r in conn.execute("SELECT reason FROM sync_parked ORDER BY reason").fetchall()]


def test_a_key_held_by_a_record_the_server_knows_parks_with_the_readable_reason(two):
    a, b = two["a"], two["b"]
    a.transport.cut = True
    mine = rid(a.write(doc("Ключ Алекса", key="kb16")))
    a.transport.cut = False
    # as if the server knew this record (a rename of it has not come yet): its key is not taken off
    a.conn.execute("INSERT INTO sync_known (ref, remote, kind) VALUES (%s, %s, 'atom')",
                   (mine, sync.get(a.conn, "team").id))
    bella = rid(b.write(doc("Ключ Беллы", key="kb16")))
    b.exchange()
    a.exchange()
    assert a.conn.execute("SELECT key FROM atom WHERE id = %s", (mine,)).fetchone()[0] == "kb16"
    assert _parked(a.conn) == [f"atm:{bella}: the key 'kb16' is already taken by another record in this crystal"]


def test_an_overlapping_edition_parks_with_the_readable_reason(two):
    a, b = two["a"], two["b"]
    document = rid(b.write(doc("Норматив")))
    b.exchange()
    a.exchange()
    a.transport.cut = True
    a.write({"kind": "edition", "label": {"ru": "Редакция Алекса"}, "edition_of": f"atm:{document}",
             "valid_from": "2020-01-01"})
    a.transport.cut = False
    bella = rid(b.write({"kind": "edition", "label": {"ru": "Редакция Беллы"}, "edition_of": f"atm:{document}",
                         "valid_from": "2021-01-01"}))
    b.exchange()
    a.exchange()
    assert _parked(a.conn) == [f"atm:{bella}: the validity period overlaps another edition of the same document"]


def test_team_to_personal_link_refused_before_sending(two):
    a = two["a"]
    personal = rid(a.write(doc("Личная"), crystal=None))
    with pytest.raises(api.BadRequest):
        a.write(doc("Командная", ref="@t"), links=[{"rel": "see_also", "src": "@t", "dst": f"atm:{personal}"}])
    team_record = rid(a.write(doc("Командная")))
    # и в обход службы: правило записи (records._plan_link) и сторож базы — оба отказывают
    with pytest.raises((psycopg.errors.RaiseException, records.RecordError)):
        records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{team_record}", "dst": f"atm:{personal}"}],
                       agent=a.agent)
    with pytest.raises(psycopg.errors.RaiseException, match="cannot link"), sync.local_writes(a.conn):
        a.conn.execute("INSERT INTO link (id, rel, src_atom, dst_atom, changeset_id, agent, created_at) "
                       "SELECT %s, 'see_also', %s, %s, changeset_id, %s, now() FROM atom_revision WHERE atom_id = %s",
                       (uuid7(), team_record, personal, a.agent, team_record))


def test_a_personal_record_may_link_to_a_team_record(two):
    a = two["a"]
    team_record = rid(a.write(doc("Командная")))
    a.exchange()
    personal = rid(a.write(doc("Личная"), crystal=None))
    records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{personal}", "dst": f"atm:{team_record}"}],
                   agent=a.agent)
    a.exchange()
    assert two["server"].execute("SELECT count(*) FROM link").fetchone()[0] == 0     # личная связь не уходит


def test_a_pulled_document_for_a_personal_record_is_refused(two):
    a, b = two["a"], two["b"]
    personal = rid(b.write(doc("Личная Беллы"), crystal=None))
    a.write(doc("Командная"))
    a.exchange()
    remote = sync.get(b.conn, "team")
    batch = b.transport.request("GET", f"{V1}/sync/changes", params={"after": remote.cursor, "mark": str(remote.cursor_mark)}).json()
    record = next(d for d in batch["documents"] if d["type"] == "record")
    batch["documents"].append({**record, "id": str(personal), "status": "rejected", "status_log": []})
    sync.apply_batch(b.conn, remote, batch)
    # versions of one record: the document becomes a cloud row beside the personal one; the personal row stays
    assert b.conn.execute("SELECT status, crystal::text FROM atom WHERE id = %s", (personal,)).fetchone() == \
        ("verified", b.personal)
    assert b.conn.execute("SELECT status FROM atom WHERE origin = %s AND crystal = %s",
                          (personal, b.crystal)).fetchone() == ("rejected",)
    assert b.conn.execute("SELECT 1 FROM sync_known WHERE ref = %s", (personal,)).fetchone() is None


def test_a_body_that_does_not_match_its_hash_is_refused(two):
    a, b = two["a"], two["b"]
    a.write(doc("Честная"))
    a.exchange()
    remote = sync.get(b.conn, "team")
    batch = b.transport.request("GET", f"{V1}/sync/changes", params={"after": remote.cursor, "mark": str(remote.cursor_mark)}).json()
    revision = next(d for d in batch["documents"] if d["type"] == "revision")
    revision["payload"] = {**revision["payload"], "label": {"ru": "Подменённая"}}
    sync.apply_batch(b.conn, remote, batch)
    assert b.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (revision["id"],)).fetchone() is None
    assert b.conn.execute("SELECT reason FROM sync_parked").fetchone()[0].endswith("does not match its content hash")


# --- состояние связи ---

def test_server_restored_from_backup_continues_and_keeps_copy(two):
    # spec of versions: «Сервер восстановили из копии: подключение продолжается» — the copy reads the server again
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("До восстановления")))
    a.exchange()
    b.exchange()
    b.conn.execute("UPDATE remote SET cursor_mark = %s WHERE name = 'team'", (uuid.uuid4(),))   # журнал «не тот»
    after = rid(a.write(doc("После")))
    a.exchange()
    b.exchange()
    assert sync.get(b.conn, "team").state == "in_sync"
    assert revisions(b.conn, record_id)[0][2] == "До восстановления"
    assert revisions(b.conn, after)[0][2] == "После"
    assert b.conn.execute("SELECT count(*) FROM sync_known WHERE NOT confirmed").fetchone()[0] == 0


def test_other_base_stops_exchange(two):
    b = two["b"]
    b.conn.execute("UPDATE remote SET base = %s WHERE name = 'team'", (uuid7(),))
    with pytest.raises(sync.SyncError):
        b.exchange()
    assert sync.get(b.conn, "team").state == "other_server"


def test_newer_format_stops_exchange(two):
    b = two["b"]

    def newer(method, path, answer):
        body = answer.json()
        if isinstance(body, dict) and "format" in body:
            body["format"] = "amem.sync/2"
            import json
            return sync.Answer(answer.status, json.dumps(body).encode(), answer.content_type)
        return answer

    b.transport.rewrite = newer
    with pytest.raises(sync.SyncError):
        b.exchange()
    assert sync.get(b.conn, "team").state == "format_newer"


def test_removed_member_keeps_unsent_records_and_cannot_write_new_ones(two):
    a, server, world = two["a"], two["server"], two["world"]
    a.transport.cut = True
    kept = rid(a.write(doc("Неотправленная")))
    a.transport.cut = False
    team.remove(server, a.uid, actor=uuid.UUID(world["admin"]["uid"]))
    with pytest.raises(sync.SyncError):
        a.exchange()
    assert sync.get(a.conn, "team").state == "revoked"
    assert revisions(a.conn, kept)[0][2] == "Неотправленная"             # копия читается
    with pytest.raises(api.Forbidden, match="revoked"):                  # amemo.binding.refusal, до сторожа копии
        a.write(doc("Новая после исключения"))
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (kept,)).fetchone() is None


def test_client_clock_ahead_does_not_reorder_history(two, monkeypatch):
    a, b = two["a"], two["b"]
    ahead = datetime.now(timezone.utc) + timedelta(days=3)
    with monkeypatch.context() as patch:
        patch.setattr(records, "_now", lambda: ahead)
        record_id = rid(a.write(doc("Часы впереди")))
    a.exchange()
    b.exchange()
    at = b.conn.execute("SELECT recorded_at FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0]
    assert at <= datetime.now(timezone.utc) + timedelta(minutes=1)        # время сервера, не часов участника
    local = a.conn.execute("SELECT recorded_at FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0]
    assert local == ahead                                                # у автора — своё время


# --- ключ, сторож, выключение, публикация ---

def test_same_key_in_personal_and_team_crystal(two):
    a, b = two["a"], two["b"]
    personal = rid(b.write(doc("Личная", key="kb20"), crystal=None))
    team_record = rid(a.write(doc("Командная", key="kb20")))
    a.exchange()
    b.exchange()
    assert records.resolve(b.conn, "atm:kb20")[1] == personal
    assert records.resolve(b.conn, "atm:kb20", b.crystal)[1] == team_record


def test_guard_refuses_local_edits_of_known_team_records(two):
    a = two["a"]
    record_id = rid(a.write(doc("Известная")))
    a.exchange()
    with pytest.raises(psycopg.errors.RaiseException):
        records.set_status(a.conn, "atom", record_id, "deprecated", agent=a.agent, reason="мимо сервера")
    with pytest.raises(psycopg.errors.RaiseException):
        records.commit(a.conn, [records.Item("atom", doc("Мимо сервера"), record_id)], agent=a.agent)


def test_disable_removes_copy_only_after_unsent_is_moved_and_keeps_anchors(two):
    a = two["a"]
    anchor = rid(a.write(doc("Якорь")))
    gone = rid(a.write(doc("Уйдёт")))
    a.exchange()
    personal = rid(a.write(doc("Личная со связью"), crystal=None))
    records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{personal}", "dst": f"atm:{anchor}"}],
                   agent=a.agent)
    a.transport.cut = True
    draft = rid(a.write(doc("Не отправлена")))
    with pytest.raises(sync.SyncError) as e:
        sync.disable(a.conn, "team", confirm=True, agent=a.agent)
    assert e.value.code == "unsent_records"
    with pytest.raises(sync.SyncError) as e:
        sync.disable(a.conn, "team", confirm=False, move_to=a.personal, agent=a.agent)
    assert e.value.code == "confirm_required"
    done = sync.disable(a.conn, "team", confirm=True, move_to=a.personal, agent=a.agent)
    assert done["moved"] == 1 and done["kept"] == 1
    assert a.conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (draft,)).fetchone()[0] == a.personal
    assert a.conn.execute("SELECT 1 FROM atom WHERE id = %s", (gone,)).fetchone() is None
    assert revisions(a.conn, anchor)[0][2] == "Якорь"
    assert a.conn.execute("SELECT 1 FROM atom WHERE id = %s", (personal,)).fetchone() is not None
    assert sync.get(a.conn, "team").sync is False


def test_a_page_on_its_way_while_the_copy_goes_brings_nothing_back(two):
    # read-20 brief-0: «Хранить кратко» during an exchange; the pages after it filled the removed copy again
    a, b = two["a"], two["b"]
    for i in range(3):
        a.write(doc(f"Запись {i}"))
    a.exchange()
    asked = []

    def off(method, path, answer):
        if path == "/api/v1/sync/changes":
            asked.append(path)
            if len(asked) == 1:                             # the page is read, not yet applied
                sync.disable(b.conn, "team", confirm=True, agent=b.agent)
        return answer

    b.transport.rewrite = off
    assert sync.pull(b.conn, "team", b.transport, limit=1)["applied"] == 0
    assert len(asked) == 1 and sync.get(b.conn, "team").sync is False
    assert b.conn.execute("SELECT count(*) FROM atom WHERE crystal = %s", (b.crystal,)).fetchone()[0] == 0


def test_publish_moves_the_record_and_its_chain_and_sends_it(two):
    a, b = two["a"], two["b"]
    target = rid(a.write(doc("Цель"), crystal=None))
    source = rid(a.write(doc("Источник"), crystal=None))
    records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{source}", "dst": f"atm:{target}"}], agent=a.agent)
    with pytest.raises(sync.SyncError) as e:
        publish(a, [source])
    assert e.value.code == "chain_required"
    publish(a, [source], with_links=True)
    a.exchange()
    b.exchange()
    assert b.conn.execute("SELECT count(*) FROM atom WHERE id IN (%s, %s)", (source, target)).fetchone()[0] == 2


def test_a_file_with_a_wrong_hash_is_not_stored(two):
    """Порция ссылается на объект сервера; файл, который пришёл не тем, в хранилище не ложится."""
    b, server = two["b"], two["server"]
    oid = uuid7()
    data = b"file content"
    import hashlib
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    server.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'a.txt', now())",
                   (oid,))
    server.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                   "VALUES (%s, 'file', 1, %s, %s, now())", (oid, digest, len(data)))
    b.transport.rewrite = lambda method, path, answer: sync.Answer(200, b"other bytes", "application/octet-stream") \
        if "/sync/objects/" in path else answer
    b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'a.txt', now())",
                   (oid,))
    b.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                   "VALUES (%s, 'file', 1, %s, %s, now())", (oid, digest, len(data)))
    b.conn.execute("INSERT INTO sync_object (object_id, remote, origin) SELECT %s, id, 'pulled' FROM remote", (oid,))
    # a picture of a note: the file of a document is no longer fetched by itself (lit-31), a picture is
    with sync.applying(b.conn, b.crystal):
        made = records.commit(b.conn, [records.Item("atom", {**doc("С файлом"), "attachments": [
            {"object": f"obj:{oid}", "object_version": 1}]})], agent=b.agent, crystal=b.crystal)
    assert made.revisions
    stored = sync.fetch_files(b.conn, sync.get(b.conn, "team"), b.transport, b.store)
    assert stored == 0
    from amemo.ocfl_store import StoreError
    with pytest.raises(StoreError):
        b.store.content(oid, 1)
    attempts = b.conn.execute("SELECT attempts FROM sync_fetch WHERE digest = %s", (digest,)).fetchone()
    assert attempts == (1,)
    assert sync.fetch_files(b.conn, sync.get(b.conn, "team"), b.transport, b.store) == 0     # пауза: не качает
    assert b.conn.execute("SELECT attempts FROM sync_fetch WHERE digest = %s", (digest,)).fetchone() == (1,)


def test_incomplete_ontology_blocks_page_before_cursor(two):
    a, b = two["a"], two["b"]
    a.write(doc("Проверяемая схема"))
    a.exchange()
    remote = sync.get(b.conn, "team")
    batch = b.transport.request("GET", f"{V1}/sync/changes",
                                params={"after": remote.cursor, "mark": str(remote.cursor_mark)}).json()
    revision = next(d for d in batch["documents"] if d["type"] == "revision")
    revision["ontology"] = "0" * 64
    before = snapshot(b.conn)
    with pytest.raises(sync.SyncError) as exc:
        sync.apply_batch(b.conn, remote, batch)
    assert exc.value.code == "ontology_changed"
    assert sync.get(b.conn, "team").cursor == remote.cursor
    assert snapshot(b.conn) == before


def test_server_ontology_change_preserves_offline_record(two):
    from amemo.ontology import changes, registry

    a, server = two["a"], two["server"]
    a.transport.cut = True
    offline = rid(a.write(doc("Оставить до согласования")))
    previous = registry.state(a.conn, a.crystal)
    p = changes.preview(server, a.crystal, {"builtin": "research"}, owner="person:admin")
    assert p["preview"], p
    changes.apply(server, a.crystal, p["preview"], owner="person:admin")
    a.transport.cut = False
    before = sync.get(a.conn, "team").cursor
    with pytest.raises(sync.SyncError) as exc:
        a.exchange()
    assert exc.value.code == "ontology_changed"
    assert sync.get(a.conn, "team").cursor == before
    assert registry.state(a.conn, a.crystal) == previous
    assert revisions(a.conn, offline)
    assert not revisions(server, offline)
    assert sync.get(a.conn, "team").state == "ontology_changed"
    # the owner takes the server's schema: the offline record goes to the server's check
    sync.adopt_ontology(a.conn, "team", a.transport, store=a.store)
    assert registry.state(a.conn, a.crystal)["digest"] == registry.state(server, a.crystal)["digest"]
    assert sync.get(a.conn, "team").state != "ontology_changed"
    assert revisions(server, offline)
    with pytest.raises(sync.SyncError) as exc:
        sync.adopt_ontology(a.conn, "team", a.transport, store=a.store)
    assert exc.value.code == "ontology_not_stopped"


def test_a_server_without_synchronisation_is_named_old():
    """Сервер 0.1.0a18 не знает /sync/state (404 not_found): участник слышит, что сервер старый и его надо обновить,
    а не «сервер ответил 404» (живая проверка обновления с 0.1.0a18)."""
    class Old(sync.Transport):
        def request(self, method, path, *, params=None, json_body=None, data=None, headers=None):
            return sync.Answer(404, b'{"code": "not_found", "title": "Not found"}', "application/problem+json")

    with pytest.raises(sync.SyncError) as e:
        sync.server_state(Old())
    assert e.value.code == "server_old" and "update it" in str(e.value)
