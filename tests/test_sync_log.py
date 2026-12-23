"""Журнал изменений сервера команды и документы amem.sync/1 (план 2026-12-14-amemo-crystal-sync, задачи 2–3)."""
import threading
import uuid

import pytest

from amemo import crystals, db, sync_docs, team
from amemo.records import Item, commit, set_status
from conftest import app_connect

AGENT = "model:claude"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


@pytest.fixture
def server(kb):
    team.init(kb)
    return kb


def doc(label: str, **extra) -> dict:
    return {"kind": "document", "label": {"ru": label}, **extra}


def log(conn) -> list[tuple]:
    return conn.execute("SELECT seq, kind, ref FROM sync_log ORDER BY seq").fetchall()


def test_no_log_outside_team_mode(kb):
    commit(kb, [Item("atom", doc("Личная"))], agent=AGENT)
    assert log(kb) == []


def test_a_write_logs_its_record_revision_and_person(server):
    before = len(log(server))
    made = commit(server, [Item("atom", doc("Командная"))], agent="person:anna").revisions[0]
    rows = log(server)[before:]
    kinds = {(kind, ref) for _, kind, ref in rows}
    assert ("atom", made.record_id) in kinds and ("revision", made.revision_id) in kinds
    seqs = [seq for seq, _, _ in rows]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)
    # одна транзакция — один tx у всех её строк
    assert server.execute("SELECT count(DISTINCT tx) FROM sync_log WHERE seq = ANY(%s)", (seqs,)).fetchone()[0] == 1


def test_an_uncommitted_write_gets_its_number_only_at_commit(server, dsn):
    """Номер выдаётся при фиксации: транзакция, начатая раньше, но зафиксированная позже, получает номер больше —
    читатель, уже прочитавший «до N», увидит её после N."""
    commit(server, [Item("atom", doc("Агент уже есть"))], agent=AGENT)     # иначе быстрая ждала бы строку agent
    slow = app_connect(dsn, autocommit=True)
    try:
        with slow.transaction():
            commit(slow, [Item("atom", doc("Медленная"))], agent=AGENT)
            fast = commit(server, [Item("atom", doc("Быстрая"))], agent=AGENT).revisions[0]
            read = sync_docs.changes(server, after=0)
            ids = {d["id"] for d in read["documents"] if d["type"] == "record"}
            assert str(fast.record_id) in ids
            cursor, mark = read["next"], read["mark"]
        later = sync_docs.changes(server, after=cursor, mark=mark)
        labels = [d["payload"]["label"]["ru"] for d in later["documents"] if d["type"] == "revision"]
        assert labels == ["Медленная"]
    finally:
        slow.close()


def test_log_misses_nothing_under_concurrent_writers(server, dsn):
    """8 писателей по 15 записей; читатель читает порциями, пока писатели работают: объединение прочитанного —
    все записи, номера каждой порции строго больше прежних."""
    written: list[uuid.UUID] = []
    lock = threading.Lock()
    stop = threading.Event()
    errors: list[BaseException] = []

    def writer(i: int) -> None:
        try:
            with app_connect(dsn, autocommit=True) as conn:
                for k in range(15):
                    rev = commit(conn, [Item("atom", doc(f"{i}-{k}"))], agent=AGENT).revisions[0]
                    with lock:
                        written.append(rev.record_id)
        except BaseException as e:                       # noqa: BLE001
            errors.append(e)

    seen: set[str] = set()
    cursor, mark, last_seq = 0, None, 0
    threads = [threading.Thread(target=writer, args=(i,)) for i in range(8)]
    for t in threads:
        t.start()
    with app_connect(dsn, autocommit=True) as reader:
        while True:
            alive = any(t.is_alive() for t in threads)
            batch = sync_docs.changes(reader, after=cursor, mark=mark, limit=7)
            seqs = [s for (s,) in reader.execute("SELECT seq FROM sync_log WHERE seq > %s AND seq <= %s",
                                                (cursor, batch["next"])).fetchall()]
            assert all(s > last_seq for s in seqs)
            last_seq = max(seqs, default=last_seq)
            seen |= {d["id"] for d in batch["documents"] if d["type"] == "record"}
            cursor, mark = batch["next"], batch["mark"]
            if not alive and not batch["more"]:
                break
    for t in threads:
        t.join()
    stop.set()
    assert not errors
    assert {str(x) for x in written} <= seen


def test_batch_is_closed_over_its_references(server):
    """Порция после строки ревизии несёт и запись, и пакет, и человека пакета, хотя их строки журнала раньше."""
    made = commit(server, [Item("atom", doc("Первая"))], agent="person:anna").revisions[0]
    cursor = sync_docs.changes(server)["next"]
    mark = sync_docs.changes(server)["mark"]
    set_status(server, "atom", made.record_id, "verified", agent="person:anna", reason="проверено")
    batch = sync_docs.changes(server, after=cursor, mark=mark)
    types = [d["type"] for d in batch["documents"]]
    assert "record" in types
    assert types == sorted(types, key=sync_docs.ORDER.index)
    record = next(d for d in batch["documents"] if d["type"] == "record")
    assert record["status"] == "verified" and record["status_log"][-1]["status"] == "verified"
    assert any(d["type"] == "person" and d["agent"] == "person:anna" for d in batch["documents"])


def test_other_crystals_of_the_server_are_not_sent(server):
    other = crystals.create(server, "Другой", agent="person:anna")["id"]
    commit(server, [Item("atom", doc("Не командная"))], agent=AGENT, crystal=other)
    batch = sync_docs.changes(server)
    assert not [d for d in batch["documents"] if d["type"] in ("record", "revision")]


def test_wrong_mark_is_cursor_unknown(server):
    commit(server, [Item("atom", doc("Запись"))], agent=AGENT)
    batch = sync_docs.changes(server)
    with pytest.raises(sync_docs.SyncError) as e:
        sync_docs.changes(server, after=batch["next"], mark=str(uuid.uuid4()))
    assert e.value.code == "cursor_unknown"
    with pytest.raises(sync_docs.SyncError):
        sync_docs.changes(server, after=batch["next"] + 100, mark=batch["mark"])


def test_reading_twice_gives_the_same_documents(server):
    commit(server, [Item("atom", doc("Запись"))], agent=AGENT)
    assert sync_docs.changes(server) == sync_docs.changes(server)
