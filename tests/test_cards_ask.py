"""«Каталист» на карточке (литература, lit-20): П11.5 — модели уходит текст только первых двух страниц и последней,
и только после «Спросить». Модель поддельная: функция, которая запоминает вопрос. Тесты идут в CI (база)."""
import json

import pymupdf
import pytest

from amemo import cards_fill, objects, scans, sources
from test_doc_jobs import _wait
from test_service_write import PERSON, V1

pytest_plugins = ["test_service_write"]

# at least MIN_CHARS_PER_PAGE (50) letters a page on average: a shorter PDF counts as one without a text layer
PAGES = ["Wind loads on glass facades. Ivanov I. A report of the facade laboratory.",
         "Introduction: page two of the report, where the method is described.",
         "Page three holds the private middle of the report, never sent to a model.",
         "References. Publisher ACME, 2020. The last page of the report ends here."]


def _pdf(path, pages):
    doc = pymupdf.open()
    for text in pages:
        doc.new_page().insert_text((72, 72), text)
    doc.save(path)
    doc.close()


def _card(kb, store, tmp_path):
    path = tmp_path / "wind.pdf"
    _pdf(path, PAGES)
    v = objects.add_file(kb, store, path, agent=PERSON).version
    card = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=path)
    objects.extraction(kb, store, v.object_id, v.n)
    return card


def test_p11_5_ask_sends_pages_one_two_and_last_fills_empty_fields_and_proposes_the_rest(kb, store, tmp_path):
    card = _card(kb, store, tmp_path)
    asked = []

    def model(prompt):
        asked.append(prompt)
        return json.dumps({"title": "Wind loads on glass facades", "publisher": "ACME",
                           "issued": {"date-parts": [[2020]]}, "author": [{"family": "Ivanov", "given": "I."}]})

    before = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()[0]["bib"]["title"]
    got = cards_fill.ask(kb, store, card, agent=PERSON, generate=model)
    [prompt] = asked
    assert PAGES[0][:20] in prompt and PAGES[1][:20] in prompt and PAGES[3][:20] in prompt
    assert "private middle" not in prompt
    payload = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()[0]
    # empty fields: written with the origin agent; the title was there before (file name or step 1): a proposal,
    # not overwritten
    assert set(got["written"]) == {"publisher", "issued", "author"}
    assert payload["bib"]["publisher"] == "ACME" and payload["bib_by"]["publisher"] == "agent"
    assert before and before != "Wind loads on glass facades" and payload["bib"]["title"] == before
    fields = kb.execute("SELECT origin, fields FROM card_proposal WHERE id = %s", (got["proposal"],)).fetchone()
    assert fields[0] == "agent" and fields[1]["title"]["value"] == "Wind loads on glass facades"


def test_p11_5_without_ask_the_model_is_not_asked(start, kb, store, tmp_path, monkeypatch):
    card = _card(kb, store, tmp_path)
    monkeypatch.setattr(cards_fill, "model", lambda conn: (_ for _ in ()).throw(AssertionError("the model was asked")))
    client = start(person=True)
    got = client.post(f"{V1}/documents/fill", json={"cards": [str(card)]})
    assert got.status_code == 200, got.text
    assert got.json() == {"files": 1}


def _prompt(*pages):
    return cards_fill.ASK + "\n\n" + json.dumps({"pages": pages}, ensure_ascii=False)


def test_partial_scan_in_single_and_background_fill_uses_the_real_last_page_only(start, kb, store, tmp_path,
                                                                               monkeypatch):
    path = tmp_path / "scan.pdf"
    _pdf(path, [f"Layer {n}" for n in range(1, 11)])
    v = objects.add_file(kb, store, path, agent=PERSON, text=False).version
    card = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON)
    monkeypatch.setattr(sources, "read_page", lambda file, n: (f"OCR {n}", "ocr", 10))
    for i in range(1, 4):
        assert scans.read_page(kb, store, v.object_id, v.n) == (i, 10)
    part = cards_fill.part(kb, store, card, "3-5", agent=PERSON)
    other = tmp_path / "another.txt"
    other.write_text("Another file, never sent", encoding="utf-8")
    second = objects.add_file(kb, store, other, agent=PERSON).version
    assert cards_fill.second_file(kb, store, card, str(second.object_id), second.n, agent=PERSON)

    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    client = start(person=True)
    cards = [str(card), str(part), str(card)]
    url = f"{V1}/documents/fill"
    assert client.post(url, json={"cards": cards}).json() == {"files": 2}
    assert not asked
    assert client.post(url, json={"cards": cards[:1], "ask": True}).status_code == 200
    first_two = _prompt("OCR 1", "OCR 2")
    assert asked == [first_two]
    job = client.post(url, json={"cards": cards, "ask": True}).json()["job"]
    assert _wait(client, job["id"])["failed"] == 0
    assert asked == [first_two] * 3
    for i in range(4, 11):
        assert scans.read_page(kb, store, v.object_id, v.n) == (i, 10)
    job = client.post(url, json={"cards": cards, "ask": True}).json()["job"]
    assert _wait(client, job["id"])["failed"] == 0
    assert asked == [first_two] * 3 + [_prompt("OCR 1", "OCR 2", "OCR 10")] * 2


@pytest.mark.parametrize("count,only", [(1, None), (2, None), (4, None), (4, objects.COVER_PAGES)])
def test_saved_pages_need_no_file_and_no_further_reading(kb, store, tmp_path, monkeypatch, count, only):
    path = tmp_path / "paper.pdf"
    _pdf(path, PAGES[:count])
    v = objects.add_file(kb, store, path, agent=PERSON, only=only).version
    card = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON)
    monkeypatch.setattr(objects, "locate", lambda *args: pytest.fail("opened the file"))
    asked = []
    cards_fill.ask(kb, store, card, agent=PERSON, generate=lambda prompt: asked.append(prompt) or "{}")
    assert asked == [_prompt(*(PAGES[i - 1] + "\n" for i in sorted({1, min(2, count), count})))]


@pytest.mark.parametrize("mode,expected", [
    ("unknown", ["first", "second"]),
    ("wrong_pdf", ["first", "second"]),
    ("old_pdf", ["first", "second", "last"]),
    ("blank", []),
    ("marker", []),
    ("empty_covers", []),
    ("no_cache", ["one\n", "two\n", "four\n"]),
    ("wrong_pdf_no_cache", []),
])
def test_only_a_matching_pdf_can_supply_missing_length_or_text(kb, store, tmp_path, monkeypatch, mode, expected):
    path = tmp_path / "older.pdf"
    _pdf(path, ["one", "two", "private", "four"])
    v = objects.add_file(kb, store, path, agent=PERSON, text=False).version
    card = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON)
    if mode == "marker":
        kb.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, 0, '', 'image')",
                   (v.digest,))
    elif mode == "empty_covers":
        kb.execute("INSERT INTO object_facts (digest, pages, read_pages) VALUES (%s, 4, '[]') "
                   "ON CONFLICT (digest) DO UPDATE SET pages = 4, read_pages = '[]'", (v.digest,))
    elif "no_cache" not in mode:
        rows = ["first", "second", "private"] if mode != "blank" else ["", "  ", "private"]
        if mode == "old_pdf":
            rows.append("last")
        for i, text in enumerate(rows, 1):
            kb.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, %s, %s, 'ocr')",
                       (v.digest, i, text))
    if mode.startswith("wrong_pdf"):
        path = tmp_path / "replacement.pdf"
        _pdf(path, ["different", "bytes", "wrong last"])
    if mode == "unknown":
        path = tmp_path / "missing.pdf"
    monkeypatch.setattr(objects, "locate", lambda *args: path)
    asked = []
    cards_fill.ask(kb, store, card, agent=PERSON, generate=lambda prompt: asked.append(prompt) or "{}")
    assert asked == ([_prompt(*expected)] if expected else [])
