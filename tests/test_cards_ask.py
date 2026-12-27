"""«Каталист» на карточке (литература, lit-20): П11.5 — модели уходит текст только первых двух страниц и последней,
и только после «Спросить». Модель поддельная: функция, которая запоминает вопрос. Тесты идут в CI (база)."""
import json

import pymupdf

from amemo import cards_fill, objects
from test_service_write import PERSON, V1

pytest_plugins = ["test_service_write"]

# at least MIN_CHARS_PER_PAGE (50) letters a page on average: a shorter PDF counts as one without a text layer
PAGES = ["Wind loads on glass facades. Ivanov I. A report of the facade laboratory.",
         "Introduction: page two of the report, where the method is described.",
         "Page three holds the private middle of the report, never sent to a model.",
         "References. Publisher ACME, 2020. The last page of the report ends here."]


def _card(kb, store, tmp_path):
    path = tmp_path / "wind.pdf"
    doc = pymupdf.open()
    for text in PAGES:
        doc.new_page().insert_text((72, 72), text)
    doc.save(path)
    doc.close()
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
