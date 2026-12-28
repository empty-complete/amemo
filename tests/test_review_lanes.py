"""Дорожка пункта очереди (review.lane_sql): вопрос человеку, сравнение Каталиста или тишина. Она вычисляется, поэтому
пункт переходит сам: пришёл файл, вышла новая версия, запись ушла в облачный кристалл."""
import hashlib
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from amemo import authorship, check, crystals, db, moved, objects, records, review, rights
from amemo.check import Proposal, templates
from amemo.check.report import Report
from amemo.ids import uuid7
from amemo.maintenance import verify
from catalyst_support import distinct
from check_support import CHECK_PACK, atom, source_md, value
from maintenance_support import cloud

AUTHOR, PERSON = "model:writer", "person:ann"
NOTE = "Заметки/заметка.md"
QUOTE = "Кронштейн КБ-14 крепится одним анкером"

LANES = [
    ("edit", {}, "person"),
    ("divergence", {}, "person"),
    ("semantic_doubt", {"outcome": "refuted"}, "person"),
    ("high_risk", {"risk": ["conflict"]}, "person"),
    ("high_risk", {"risk": ["template:memo:always"]}, "person"),               # «всегда» своего шаблона человека
    ("high_risk", {"risk": ["template:decision:always"]}, "catalyst"),         # пункт, поставленный ядром до 2.2.2
    ("high_risk", {"risk": ["template:rule:numeric"]}, "catalyst"),
    ("semantic", {}, "catalyst"),
    ("warning", {}, "catalyst"),
    ("imported", {}, "catalyst"),
    ("semantic_doubt", {"outcome": "uncertain"}, "quiet"),                     # вопрос 0.1.0a19: «не уверен»
    ("warning", {"undo_of": "отменённое решение"}, "quiet"),
    ("duplicate", {}, "catalyst"),                                             # пару ставит только поиск
    ("audit", {}, "person"),                                                   # человек отложил запись себе
    ("calibration", {}, "person"),
    ("audit", {"verification": "сравнение Каталиста"}, "quiet"),               # выборка, поставленная заново отменой
    ("audit", {"made": "copy"}, "quiet"),                                      # программа поставила за человека
    ("audit", {"note": "A personal copy of atm:1: the original is draft, not verified"}, "quiet"),     # 0.1.0a19
    ("audit", {"note": "An own version of atm:1: the cloud text is draft, not verified"}, "quiet"),
    ("audit", {"note": "сверить с чертежом"}, "person"),
    ("source_changed", {}, "quiet"),                                           # новой версии у файла нет
]


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    return pg


def send(conn, store, docs, body, agent=AUTHOR) -> dict:
    result = check.submit(conn, store, docs, [Proposal("atom", body, None)], agent=agent)
    assert result.state == "approved", result.report["issues"]
    return result.records[0]


def ask(conn, rec, reason, details=None, *, agent=PERSON, changeset=None):
    """Единственный открытый пункт записи: прежние закрыты."""
    with conn.transaction():
        records._ensure_agent(conn, agent)
        conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE record_id = %s "
                     "AND state = 'queued'", (rec["record_id"],))
        return review.insert_item(conn, "atom", rec["record_id"], rec["revision_id"], reason, changeset_id=changeset,
                                  details=details or {}, agent=agent, at=datetime.now(timezone.utc))["id"]


def test_the_lane_of_every_reason(kb, store, docs):
    rec = send(kb, store, docs, distinct(1))
    assert {reason for reason, _, _ in LANES} == set(review.REASONS)
    for reason, details, lane in LANES:
        assert review.lane(kb, ask(kb, rec, reason, details)) == lane, (reason, details)


def test_a_sample_of_the_program_asks_nobody(kb, store, docs):
    rec = send(kb, store, docs, distinct(1))
    changeset = kb.execute("SELECT changeset_id FROM atom_revision WHERE id = %s", (rec["revision_id"],)).fetchone()[0]
    assert review.lane(kb, ask(kb, rec, "audit", agent=AUTHOR)) == "quiet"
    # правка человека оставила запись auto_verified: выборка пакета, хотя агент пакета — человек
    assert review.lane(kb, ask(kb, rec, "duplicate", agent=AUTHOR, changeset=changeset)) == "quiet"    # пункт проверки
    sample = ask(kb, rec, "audit", changeset=changeset)
    assert review.lane(kb, sample) == "quiet"
    # человек спросил сам: его вопрос заменяет выборку, а не прячется за ней
    mine = review.enqueue(kb, f"atm:{rec['record_id']}", "audit", agent=PERSON)
    assert mine != sample and review.lane(kb, mine) == "person"


def test_a_record_with_nothing_to_compare_waits_quietly(kb, store, docs):
    bare = send(kb, store, docs, atom("@bare"))                                # источник без цитаты
    own = send(kb, store, docs, distinct(2), agent=authorship.KEEPER_AGENT)
    # на сервере команды: Каталист участника, model:keeper.anna
    member = send(kb, store, docs, distinct(4), agent=f"{authorship.KEEPER_THERE}anna")
    private = send(kb, store, docs, distinct(3, scope={"visibility": "private"}), agent=PERSON)
    for rec in (bare, own, member, private):
        assert review.lane(kb, ask(kb, rec, "warning")) == "quiet"
        assert review.lane(kb, ask(kb, rec, "edit")) == "person"               # вопрос человеку от этого не зависит


def test_the_questions_of_a_cloud_copy_are_asked_by_its_server(kb, store, docs):
    a, b = send(kb, store, docs, distinct(1)), send(kb, store, docs, distinct(2))
    edit, warning = ask(kb, a, "edit"), ask(kb, b, "warning")
    cloud(kb, f"atm:{a['record_id']}", f"atm:{b['record_id']}")
    assert review.lane(kb, edit) == review.lane(kb, warning) == "quiet"
    shown = dict(kb.execute(f"SELECT ri.id, {review.lane_sql(copies=True)} FROM review_item ri "
                            "WHERE ri.state = 'queued'").fetchall())
    assert shown == {edit: "person", warning: "quiet"}                         # экран очереди: решают её там


def test_a_crystal_he_only_reads_keeps_its_questions_and_gives_nothing_to_compare(kb, store, docs):
    a, b = send(kb, store, docs, distinct(1)), send(kb, store, docs, distinct(2))
    edit, warning = ask(kb, a, "edit"), ask(kb, b, "warning")
    assert (review.lane(kb, edit), review.lane(kb, warning), verify.open_count(kb)) == ("person", "catalyst", 1)
    with rights.using(kb, rights.Rights((rights.CATALYST,), frozenset({crystals.main_id(kb)}), frozenset())):
        assert (review.lane(kb, edit), review.lane(kb, warning), verify.open_count(kb)) == ("person", "quiet", 0)


@pytest.mark.parametrize("code, rules, risk, question", [
    ("decision", ["always"], [], False),
    ("decision", ["always", "numeric"], ["template:decision:numeric"], False),
    ("deviation", ["always"], ["template:deviation:always"], False),           # вопрос — только departures
    ("memo", ["always"], ["template:memo:always"], True),
])
def test_only_an_own_always_of_the_person_is_a_question(code, rules, risk, question):
    """Снимок схемы кристалла хранит decision 1.1.0 с его «всегда» и после обновления ядра: оно не спрашивает."""
    kept = {code: {"target": "atom", "version": "1.1.0", "applies_to": code, "high_risk": rules}}
    item = SimpleNamespace(target="atom", code=code, label="@a", rules=templates.rules_for(kept, "atom", code),
                           payload={"content": {"values": [value("mass", 3, "kg")]}})
    plan = check._risk(item, Report(), {})
    assert (plan.risk, plan.question) == (risk, question)


def before_its_file(kb, store, docs, *, paths=()) -> tuple:
    """Запись о файле, которого здесь ещё нет: (байты файла, объект, ревизия, now — итог сверки, статус, дорожка)."""
    raw = f"# Узел\n\n## Кронштейн\n\n{QUOTE}.\n".encode()
    digest, oid = "sha256:" + hashlib.sha256(raw).hexdigest(), uuid7()
    objects.adopt(kb, store, {"id": str(oid), "kind": "file", "original_name": "заметка.md",
                              "media_type": "text/markdown", "logical_paths": list(paths),
                              "versions": [{"n": 1, "digest": digest, "size": len(raw),
                                            "recorded_at": "2026-01-01T00:00:00+00:00"}]}, files={}, agent=PERSON)
    body = atom("@a", sources=[{**source_md(None, QUOTE), "object": f"obj:{oid}", "object_version": 1,
                                "digest": digest}])
    rec = send(kb, store, docs, body)

    def now() -> tuple:
        return kb.execute(f"SELECT s.verdict, a.status, {review.lane_sql()} FROM review_item ri JOIN atom a "
                          "ON a.id = ri.record_id JOIN source s ON s.atom_revision_id = ri.atom_revision_id "
                          "WHERE a.id = %s AND ri.state = 'queued'", (rec["record_id"],)).fetchone()

    assert now() == ("no_file", "draft", "quiet")
    return raw, oid, rec["revision_id"], now


def test_a_record_written_before_its_file_is_compared_when_the_file_comes(kb, store, docs):
    raw, _, revision, now = before_its_file(kb, store, docs)
    (docs / NOTE).write_bytes(raw)
    digest = objects.ingest(kb, store, docs, NOTE, agent=PERSON).digest
    assert now() == ("ok", "draft", "catalyst")
    # скан: файл здесь был, а текст прочитали только теперь
    kb.execute("UPDATE source SET verdict = 'no_text' WHERE atom_revision_id = %s", (revision,))
    moved.arrived(kb, store, digest)
    assert now()[0] == "no_text"
    moved.arrived(kb, store, digest, read=True)
    assert now() == ("ok", "draft", "catalyst")


def test_a_file_the_look_finds_at_its_known_path_is_compared(kb, store, docs):
    raw, oid, _, now = before_its_file(kb, store, docs, paths=[NOTE])
    (docs / NOTE).write_bytes(raw)
    digest = "sha256:" + hashlib.sha256(raw).hexdigest()
    assert moved.look_by_path(kb, store, oid, 1, digest, len(raw), agent=PERSON) == "there"
    assert now() == ("ok", "draft", "catalyst")


def test_the_bytes_of_a_known_file_that_come_as_an_attachment_are_compared(kb, store, docs, tmp_path):
    raw, oid, _, now = before_its_file(kb, store, docs)
    outside = tmp_path / "вложение.md"
    outside.write_bytes(raw)
    assert objects.store_file(kb, store, outside, outside.name, agent=PERSON).object_id == oid
    assert now() == ("ok", "draft", "catalyst")


def test_a_known_file_moved_onto_the_place_of_another_is_compared(kb, store, docs):
    raw, _, _, now = before_its_file(kb, store, docs)
    (docs / NOTE).write_text("# Другая заметка\n", encoding="utf-8")
    other = objects.ingest(kb, store, docs, NOTE, agent=PERSON)
    assert now()[0] == "no_file"
    (docs / NOTE).write_bytes(raw)
    assert moved.new_version(kb, store, other.object_id, docs / NOTE, agent=PERSON) is None
    assert now() == ("ok", "draft", "catalyst")
