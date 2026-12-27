"""Подборка и карточки (литература 10.5, 10.2; lit-14a; П10.9, П10.10). Тесты с базой идут только в CI.
Подборка с одними подписями и keys.jsonl (тоже /3) проверяется там, где подписи появляются (net-11)."""
import json

from amemo import bundle, crystals, db, records
from amemo.records import Item

PERSON = "person:ann"
CARD = {"kind": "document", "label": {"ru": "Метеостанции"},
        "bib": {"type": "book", "title": "Метеостанции", "abstract": "Аннотация"}}
FACT = {"kind": "fact", "label": {"ru": "Факт"}, "summary_plain": {"ru": "Факт."}}


def manifest(folder) -> dict:
    return json.loads((folder / "manifest.json").read_text(encoding="utf-8"))


def test_p10_9_a_bundle_with_a_card_is_format_4_and_one_without_stays_format_3(pg, tmp_path):
    db.prepare(pg)
    fact = records.commit(pg, [Item("atom", FACT)], agent=PERSON).revisions[0]
    plain = tmp_path / "plain"
    bundle.export(pg, store=None, folder=plain, selection=bundle.Selection(refs=(f"atm:{fact.record_id}",)),
                  agent=PERSON)
    assert manifest(plain)["format"] == "amem.bundle/3"
    records.commit(pg, [Item("atom", CARD)], agent=PERSON)
    full = tmp_path / "full"
    bundle.export(pg, store=None, folder=full, selection=bundle.Selection(), agent=PERSON, crystal=crystals.main_id(pg))
    assert manifest(full)["format"] == "amem.bundle/4"
    rows = [json.loads(line) for line in (full / "atoms.jsonl").read_text(encoding="utf-8").splitlines()]
    [card] = [r for r in rows if r["revision"]["payload"].get("bib")]
    assert card["revision"]["payload"]["bib"]["abstract"] == "Аннотация"      # полный экспорт владельца — полное тело
    checked = bundle.inspect(full)                                              # a19 читает форматы 1–4
    assert checked["format"] == "amem.bundle/4" and checked["ok"]


def test_a19_reads_formats_1_to_4():
    assert bundle.READABLE == ("amem.bundle/1", "amem.bundle/2", "amem.bundle/3", "amem.bundle/4")


def test_chosen_records_with_a_card_import_and_carry_no_exact_string_of_a_home_field(pg, pg2, store2, tmp_path):
    db.prepare(pg)
    note = "Заме\u0306тка"                                         # не NFC: «й» из двух знаков
    card = records.commit(pg, [Item("atom", {**CARD, "bib": {**CARD["bib"], "note": note}})],
                          agent=PERSON).revisions[0]
    folder = tmp_path / "chosen"
    bundle.export(pg, store=None, folder=folder, selection=bundle.Selection(refs=(f"atm:{card.record_id}",)),
                  agent=PERSON)
    assert note not in (folder / "atoms.jsonl").read_text(encoding="utf-8")
    db.prepare(pg2)
    bundle.import_(pg2, store2, folder, agent=PERSON, dry_run=True)                # хэш — у тела, что ушло
