"""What changed between two versions of a record (amemo/difference.py) and how a pass of Catalyst is told about it
(amemo/maintenance/scan.py)."""
from datetime import timedelta

import pytest

from amemo import db, difference, records
from amemo.maintenance import runs, scan
from amemo.records import Item

OWNER = "person:ann"


def body(text, **extra) -> dict:
    return {"kind": "note", "label": {"ru": "Трос"}, "body": {"ru": text}, **extra}


def test_a_changed_word_comes_with_what_stands_around_it():
    long = " ".join(f"слово{i}" for i in range(20))
    old, new = body(f"{long} длина 12 м {long}"), body(f"{long} длина 14 м {long}")
    got = difference.of(old, new)
    assert got["changed"] == ["text"]
    around = " ".join(f"слово{i}" for i in range(13, 20))
    assert got["was"] == [f"{around} длина 12 м " + " ".join(f"слово{i}" for i in range(7))]
    assert got["now"] == [got["was"][0].replace("12", "14")]


def test_words_that_came_have_an_empty_before():
    got = difference.of(body("Менять трос."), body("Менять трос. Проверил Тимур."))
    assert got["now"][0].endswith("Проверил Тимур.") and "Тимур" not in got["was"][0]


def test_the_fields_are_named_and_the_same_text_gives_no_pieces():
    old = body("Менять трос.", tags=["трос"])
    new = body("Менять трос.", tags=["опоры"], valid_from="2026-11-12", about=["atm:x"])
    assert difference.of(old, new) == {"changed": ["tags", "about", "date"], "was": [], "now": []}
    assert difference.of(old, old) == {"changed": [], "was": [], "now": []}


def test_the_pieces_are_few_and_short():
    old = " ".join(f"a{i} " + "x " * 20 for i in range(12))
    got = difference.of(body(old), body(old.replace("a", "б")))
    assert len(got["was"]) == len(got["now"]) <= difference.PIECES
    assert sum(map(len, got["was"] + got["now"])) <= difference.LETTERS
    one = difference.of(body("я"), body("слово " * 2000))
    assert sum(map(len, one["was"] + one["now"])) <= difference.LETTERS


@pytest.fixture
def kb(pg, monkeypatch):
    db.prepare(pg)
    monkeypatch.setattr(scan, "SAFETY", timedelta(0))
    return pg


def now(conn):
    return conn.execute("SELECT clock_timestamp()").fetchone()[0]


def window(conn, since) -> dict:
    run = runs.start(conn, role="linker", client="claude-code", requested=None, interval_start=since,
                     interval_end=now(conn))
    rows = scan.changed(conn, runs.principal(conn, runs.issue_credential(conn, run)))["items"]
    return {r["ref"].removeprefix("atm:"): r for r in rows}


def test_a_row_says_who_wrote_and_what_changed(kb):
    edited = records.commit(kb, [Item("atom", body("Длина 12 м."))], agent=OWNER).revisions[0].record_id
    since = now(kb)
    records.commit(kb, [Item("atom", body("Длина 13 м."), edited)], agent=OWNER)
    records.commit(kb, [Item("atom", body("Длина 14 м."), edited)], agent=OWNER)
    fresh = records.commit(kb, [Item("atom", body("Новая"))], agent="model:codex").revisions[0].record_id
    own = records.commit(kb, [Item("atom", body("Вывод"))], agent="model:keeper").revisions[0].record_id
    rows = window(kb, since)
    assert (rows[str(edited)]["by"], rows[str(edited)]["new"], rows[str(edited)]["was"]) == (
        "person", False, ["Длина 12 м."])                                     # from the last pass, not from 13 m
    assert rows[str(edited)]["now"] == ["Длина 14 м."] and rows[str(edited)]["changed"] == ["text"]
    assert (rows[str(fresh)]["by"], rows[str(fresh)]["new"]) == ("program", True) and "was" not in rows[str(fresh)]
    assert rows[str(own)]["by"] == "me"
    assert window(kb, None)[str(edited)]["new"]                               # the first pass: everything is new


def test_a_private_piece_never_stands_in_a_row(kb):
    one = records.commit(kb, [Item("atom", body("Пароль <private>омега</private> там."))], agent=OWNER)
    since = now(kb)
    records.commit(kb, [Item("atom", body("Пароль сменён."), one.revisions[0].record_id)], agent=OWNER)
    assert "омега" not in repr(window(kb, since))
