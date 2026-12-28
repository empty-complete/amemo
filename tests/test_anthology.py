"""Антология: отбор verified и сравнённого с источником + preferred, подборка amem.bundle/1 и HTML-отчёт (подпроект 5,
часть F)."""
import os
import uuid
from pathlib import Path

import pytest

from amemo import anthology, bundle, check, db, records, review
from amemo.check import Proposal
from check_support import atom, entity, source_md, value
from versions_support import cloud_crystal, twin

PACKS = Path(__file__).with_name("packs")
PERSON = "person:alice"
MODEL = "model:extractor"


@pytest.fixture
def world(pg, monkeypatch, store, docs):
    """Датчик; два значения массы (preferred и normal), устаревшее, заметка; запись модели — не проверена."""
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(PACKS / "ontology")]))
    db.prepare(pg)
    r = check.submit(pg, store, docs, [
        Proposal("entity", entity("@s", cls="sensor")),
        Proposal("atom", atom("@best", kind="parameter", about=["@s"], rank="preferred",
                              sources=[source_md("заметка.md", "Масса 3 кг")], content={"values": [value("mass", 3, "kg")]})),
        Proposal("atom", atom("@alt", kind="parameter", about=["@s"], basis="author", sources=None,
                              content={"values": [value("mass", 3.2, "kg")]})),
        Proposal("atom", atom("@old", kind="note", rank="deprecated", basis="author", sources=None,
                              body={"ru": "Старое."})),
        Proposal("atom", atom("@n", kind="note", about=["@s"], basis="author", sources=None, body={"ru": "Своё."})),
    ], agent=PERSON)
    assert r.state == "approved", r.report
    m = check.submit(pg, store, docs, [
        Proposal("atom", atom("@guess", kind="note", basis="assumed", sources=None, body={"ru": "Догадка модели."})),
    ], agent=MODEL)
    assert m.state == "approved", m.report
    refs = {rec["label"]: f"atm:{rec['record_id']}"
            for rec in [*r.records, *m.records]}
    return pg, refs


def test_select_keeps_verified_and_preferred(world):
    pg, refs = world
    got = set(anthology.select(pg))
    assert refs["@best"] in got
    assert refs["@n"] in got
    assert refs["@alt"] not in got          # есть preferred по той же величине того же датчика
    assert refs["@old"] not in got          # deprecated
    assert anthology.count(pg, bundle.Selection()) == {"records": len(got), "outdated": 0, "private": 0}
    status = pg.execute("SELECT status FROM atom WHERE id = %s", (refs["@guess"][4:],)).fetchone()[0]
    assert (refs["@guess"] in got) == (status == "verified")


def test_export_writes_bundle_and_report(world, tmp_path):
    pg, refs = world
    out = tmp_path / "anthology.zip"
    res = anthology.export(pg, store=None, folder=out, agent=PERSON, title="Датчики")
    assert out.exists()
    m = res["manifest"]
    assert m["format"] == "amem.bundle/3"
    assert m["selection"]["statuses"] == ["verified"]
    assert m["counts"]["atoms"] == len(res["refs"]) == anthology.count(pg, bundle.Selection())["records"]
    assert refs["@s"] in res["refs"]
    rep = bundle.inspect(out)
    assert rep["ok"] and rep["counts"]["atoms"] == m["counts"]["atoms"]
    html = res["report"]
    assert html.startswith("<!doctype html>")
    assert "<h1>Датчики</h1>" in html
    assert "3 kg" in html and "3.2 kg" not in html
    assert "«Масса 3 кг»" in html
    assert "<h2>Документ s</h2>" in html and "<h3>Документ s</h3>" in html
    # A reference alone gives a heading, never another selected record.
    parameters = anthology.select(pg, bundle.Selection(kinds=("parameter",)))
    assert parameters == [refs["@best"]]
    filtered = anthology.report(pg, parameters)
    assert "<h2>Документ s</h2>" in filtered and "<h3>Документ s</h3>" not in filtered


def test_the_report_takes_records_compared_with_a_source(world, store, docs, tmp_path):
    """Запись программы входит, пока в ней сравнённый текст или текст человека; одного статуса мало."""
    pg, refs = world
    made = check.submit(pg, store, docs, [
        Proposal("atom", atom("@told", label={"ru": "Вес датчика"}, summary_plain={"ru": "Датчик весит три кило."},
                              sources=[source_md("заметка.md", "Масса 3 кг")]))], agent=MODEL)
    assert made.state == "approved", made.report
    told = f"atm:{made.records[0]['record_id']}"
    assert told not in anthology.select(pg)
    [item] = [q["id"] for q in made.queued if q["reason"] == "semantic"]
    review.resolve(pg, item, "confirmed", confidence=0.9, agent="model:verifier")
    records.set_status(pg, "atom", refs["@guess"][4:], "auto_verified", agent=MODEL)
    got = anthology.select(pg)
    assert told in got and refs["@guess"] not in got
    assert anthology.count(pg, bundle.Selection())["records"] == len(got)
    made = anthology.export(pg, store=None, folder=tmp_path / "anthology.zip", agent=PERSON)
    assert made["manifest"]["selection"]["statuses"] == ["verified", "auto_verified"] and told in made["refs"]
    record = uuid.UUID(told[4:])
    payload = pg.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record,)).fetchone()[0]
    for agent, stays in ((MODEL, False), (PERSON, True)):       # правка статус не меняет
        edited = {**payload, "summary_plain": {"ru": f"Правка {agent}"}}
        records.commit(pg, [records.Item("atom", edited, record)], agent=agent)
        assert (told in anthology.select(pg)) is stays
    assert pg.execute("SELECT status FROM atom WHERE id = %s", (record,)).fetchone()[0] == "auto_verified"


def test_two_versions_of_one_record_stand_once_in_the_report(world, tmp_path):
    """Своя и облачная версии одной записи: в отчёте одна, как в подборке и в числе."""
    pg, refs = world
    mine = uuid.UUID(refs["@s"][4:])
    cloud = twin(pg, mine, cloud_crystal(pg))
    assert {refs["@s"], f"atm:{cloud}"} <= set(anthology.select(pg))
    made = anthology.export(pg, store=None, folder=tmp_path / "anthology.zip", agent=PERSON)
    assert refs["@s"] in made["refs"] and f"atm:{cloud}" not in made["refs"]
    records_n = anthology.count(pg, bundle.Selection())["records"]
    assert len(made["refs"]) == made["manifest"]["counts"]["atoms"] == records_n
    assert made["report"].count("<article") == records_n


def test_empty_anthology_refuses(world, tmp_path):
    pg, _ = world
    nothing = bundle.Selection(tags=("нет",))
    with pytest.raises(bundle.BundleError, match="no records of yours and none compared with a source") as e:
        anthology.export(pg, store=None, folder=tmp_path / "x", agent=PERSON, selection=nothing)
    assert e.value.code == "bundle_empty" and anthology.count(pg, nothing)["records"] == 0


def test_report_escapes_html(world, store, docs):
    pg, _ = world
    r = check.submit(pg, store, docs, [
        Proposal("atom", atom("@x", kind="note", basis="author", sources=None,
                              summary_plain={"ru": "<script>alert(1)</script> & <b>жирно</b>"})),
    ], agent=PERSON)
    ref = f"atm:{r.records[0]['record_id']}"
    page = anthology.report(pg, [ref])
    assert "<script>" not in page and "&lt;script&gt;" in page
