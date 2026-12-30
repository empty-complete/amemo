"""«Каталист» на карточке (литература, lit-20): П11.5 — модели уходит текст только первых двух страниц и последней,
и только после «Спросить». Модель поддельная: функция, которая запоминает вопрос. Тесты идут в CI (база)."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from types import SimpleNamespace

import psycopg
import pymupdf
import pytest
from psycopg.conninfo import make_conninfo

import contract
from amemo import cards_fill, check, crystals, db, doc_jobs, objects, rights, scans, sources, visibility
from amemo.agents import accounts, chat
from amemo.catalyst import policy
from amemo.maintenance import executors, runner
from amemo.service import app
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
    assert _preview(client, [str(card)], 1)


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
    marker = _preview(client, cards, 2)
    assert not asked
    assert client.post(url, json={"cards": cards[:1], "ask": True}).status_code == 200
    first_two = _prompt("OCR 1", "OCR 2")
    assert asked == [first_two]
    job = client.post(url, json={"cards": cards, "ask": True, "plan": marker}).json()["job"]
    assert _wait(client, job["id"])["failed"] == 0
    assert asked == [first_two] * 3
    for i in range(4, 11):
        assert scans.read_page(kb, store, v.object_id, v.n) == (i, 10)
    stale = client.post(url, json={"cards": cards, "ask": True, "plan": marker})
    assert stale.status_code == 409 and stale.json()["code"] == "fill_changed"
    assert asked == [first_two] * 3
    job = client.post(url, json={"cards": cards, "ask": True}).json()["job"]
    assert _wait(client, job["id"])["failed"] == 0
    assert asked == [first_two] * 3 + [_prompt("OCR 1", "OCR 2", "OCR 10")] * 2


@pytest.mark.parametrize("count", [1, 2, 4])
def test_complete_saved_pages_need_no_file_and_no_further_reading(kb, store, tmp_path, monkeypatch, count):
    path = tmp_path / "paper.pdf"
    _pdf(path, PAGES[:count])
    v = objects.add_file(kb, store, path, agent=PERSON).version
    card = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON)
    monkeypatch.setattr(objects, "locate", lambda *args: pytest.fail("opened the file"))
    monkeypatch.setattr(objects, "_find", lambda *args: pytest.fail("looked for the file"))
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
    monkeypatch.setattr(objects, "locate", lambda *args: pytest.fail("asked Zotero or looked for a move"))
    monkeypatch.setattr(objects, "_find", lambda *args: (path, "in_place"))
    asked = []
    cards_fill.ask(kb, store, card, agent=PERSON, generate=lambda prompt: asked.append(prompt) or "{}")
    assert asked == ([_prompt(*expected)] if expected else [])


URL = f"{V1}/documents/fill"


def _preview(client, ids, count):
    body = {"cards": ids, "preview": True}
    contract.check_request(body, "/documents/fill", "post")
    result = contract.check(client.post(URL, json=body), "/documents/fill", "post")
    assert result.keys() == {"files", "plan"} and result["files"] == count
    assert len(result["plan"]) == 64
    return result["plan"]


def _text(kb, store, path, text):
    path.write_text(text, encoding="utf-8")
    return objects.add_file(kb, store, path, agent=PERSON).version


def _document(kb, store, version):
    return str(cards_fill.from_file(kb, store, version.object_id, version.n, agent=PERSON))


def test_fill_request_contract_matches_the_service_and_walkthrough(start, kb, store, tmp_path, monkeypatch):
    # The walkthrough replays the same requests, substituting its own IDs and opaque preview markers.
    table = Path(__file__).resolve().parents[1] / "web/src/test/documents-fill.json"
    schema = contract.operation("/documents/fill", "post")["requestBody"]["content"]["application/json"]["schema"]
    assert all(branch["additionalProperties"] is False for branch in schema["oneOf"])
    monkeypatch.setattr(app, "_jobs_tick", lambda app: False)
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    a = _document(kb, store, _text(kb, store, tmp_path / "a.txt", "Paper A"))
    b = _document(kb, store, _text(kb, store, tmp_path / "b.txt", "Paper B"))
    x = str(cards_fill.from_identifier(kb, store, "10.1234/absent", agent=PERSON))
    tokens = {"$a": a, "$A": a.upper(), "$b": b, "$x": x, "$max": [a] * 40, "$over": [a] * 41}

    def expand(value):
        if isinstance(value, dict):
            return {k: expand(v) for k, v in value.items()}
        if isinstance(value, list):
            return [expand(v) for v in value]
        return tokens.get(value, value)

    client = start(person=True)
    for case in json.loads(table.read_text(encoding="utf-8")):
        if "raw" in case:
            data = case["raw"]
        else:
            body = expand(case["body"])
            if case["status"] in (400, 422):
                with pytest.raises(AssertionError):
                    contract.check_request(body, "/documents/fill", "post")
            else:  # Stale and empty plans are valid requests, rejected only at execution.
                contract.check_request(body, "/documents/fill", "post")
            data = json.dumps(body)
        asked.clear()
        reply = client.post(URL, content=data, headers={"content-type": "application/json"})
        assert reply.status_code == case["status"], case
        result = contract.check(reply, "/documents/fill", "post")
        if "code" in case:
            assert result["code"] == case["code"] and not asked, case
        elif "files" in case:
            expected = {"files": case["files"]}
            if "plan" in case:
                assert result["plan"], case
                expected["plan"] = tokens.setdefault(case["plan"], result["plan"])
            assert result == expected and not asked, case
        elif "job" in case:
            job = result["job"]
            assert (job["kind"], job["total"]) == ("fill", case["job"]) and not asked, case
            assert doc_jobs.tick(kb, SimpleNamespace(store=store, agent=PERSON), budget=5)
            assert doc_jobs._row(kb, job["id"])["state"] == "done"
            assert asked == [_prompt("Paper A"), _prompt("Paper B")][:case["job"]], case
        else:
            assert case["done"] and result == {"written": [], "proposal": None}, case
            assert asked == [_prompt("Paper A")], case


def _reread(kb, digest, text, page=1):
    with kb.transaction():
        kb.execute("SELECT set_config('amemo.text_forget', 'on', true)")
        assert kb.execute("UPDATE object_text SET text = %s WHERE digest = %s AND page = %s",
                          (text, digest, page)).rowcount == 1


@pytest.mark.parametrize("mode", ["saved", "direct", "covers"])
@pytest.mark.parametrize("split", [False, True])
def test_private_span_from_the_middle_blocks_the_last_page_only_for_that_card(
        start, kb, store, tmp_path, monkeypatch, caplog, mode, split):
    monkeypatch.setattr(app, "_jobs_tick", lambda app: False)
    path = tmp_path / "paper.pdf"
    hidden = "fixture-hidden-tail"
    middle = "Middle of the report outside the excerpt. " + ("< PrI" if split else "< PrIvAtE >")
    tail = ("vAtE >" if split else "") + hidden + " and the final notes of the fixture report."
    _pdf(path, [*PAGES[:2], middle, tail])
    v = objects.add_file(kb, store, path, agent=PERSON, text=mode != "direct",
                         only=objects.COVER_PAGES if mode == "covers" else None).version
    card = _document(kb, store, v)
    before = cards_fill._card(kb, card)
    saved = kb.execute("SELECT page, text FROM object_text WHERE digest = %s ORDER BY page", (v.digest,)).fetchall()
    assert [n for n, _ in saved] == {"saved": [1, 2, 3, 4], "direct": [], "covers": [1, 2, 4]}[mode]
    if mode == "saved":
        assert middle in saved[2][1] and hidden in saved[3][1]
    other = _document(kb, store, _text(kb, store, tmp_path / "open.txt", "Public fixture"))
    asked = []

    def generate(prompt):
        asked.append(prompt)
        return '{"publisher":"Fixture","title":"Alternative heading"}'

    monkeypatch.setattr(cards_fill, "model", lambda conn: generate)
    client = start(person=True)
    single = client.post(URL, json={"cards": [card], "ask": True, "plan": _preview(client, [card], 1)})
    assert single.status_code == 409 and single.json()["code"] == "private_mark"
    assert not asked
    ids = [card, other]
    batch = client.post(URL, json={"cards": ids, "ask": True, "plan": _preview(client, ids, 2)})
    job = batch.json()["job"]["id"]
    doc_jobs.stop(kb, job)
    doc_jobs.resume(kb, job, agent=PERSON)
    assert doc_jobs.tick(kb, SimpleNamespace(store=store, agent=PERSON), budget=5)
    result = doc_jobs._row(kb, job)
    assert (result["state"], result["done"], result["failed"]) == ("done", 1, 1)
    assert asked == [_prompt("Public fixture")]
    assert cards_fill._card(kb, card) == before
    assert not kb.execute("SELECT 1 FROM card_proposal WHERE atom_id = %s AND origin = 'agent'", (card,)).fetchone()
    params, cursor = kb.execute("SELECT params, cursor FROM doc_job WHERE id = %s", (job,)).fetchone()
    exposed = single.text + batch.text + caplog.text + json.dumps([params, cursor])
    assert hidden not in exposed and middle not in exposed
    after = kb.execute("SELECT page, text FROM object_text WHERE digest = %s ORDER BY page", (v.digest,)).fetchall()
    assert after == saved


@pytest.mark.parametrize("mode", ["covers", "missing", "ocr_gap", "image", "no_last"])
def test_proving_a_gap_never_adds_pages_or_starts_ocr(kb, store, tmp_path, monkeypatch, mode):
    path = tmp_path / "paper.pdf"
    _pdf(path, PAGES)
    v = objects.add_file(kb, store, path, agent=PERSON, only=objects.COVER_PAGES).version
    card = _document(kb, store, v)
    if mode == "missing":
        path.unlink()
    if mode in ("ocr_gap", "no_last"):
        with kb.transaction():
            kb.execute("SELECT set_config('amemo.text_forget', 'on', true)")
            kb.execute("UPDATE object_text SET text_source = 'ocr' WHERE digest = %s", (v.digest,))
            if mode == "no_last":
                kb.execute("DELETE FROM object_text WHERE digest = %s AND page = 4", (v.digest,))
    if mode == "image":
        kb.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, 3, '', 'image')",
                   (v.digest,))
    monkeypatch.setattr(sources, "read_page", lambda *args: pytest.fail("started OCR"))
    monkeypatch.setattr(objects, "extraction", lambda *args: pytest.fail("started a new reading"))
    monkeypatch.setattr(objects, "locate", lambda *args: pytest.fail("looked for another file"))
    asked = []

    def generate(prompt):
        asked.append(prompt)
        return "{}"

    if mode in ("missing", "ocr_gap", "image"):
        with pytest.raises(cards_fill.Refused) as exc:
            cards_fill.ask(kb, store, card, agent=PERSON, generate=generate)
        assert exc.value.code == "not_readable" and not asked
    else:
        cards_fill.ask(kb, store, card, agent=PERSON, generate=generate)
        indices = [0, 1] if mode == "no_last" else [0, 1, 3]
        assert asked == [_prompt(*(PAGES[i] + "\n" for i in indices))]


@pytest.mark.parametrize("when", ["preview", "read", "answer"])
def test_middle_page_changes_invalidate_an_unchanged_excerpt(
        start, kb, store, tmp_path, monkeypatch, caplog, when):
    path = tmp_path / "paper.pdf"
    _pdf(path, PAGES)
    v = objects.add_file(kb, store, path, agent=PERSON).version
    card = _document(kb, store, v)
    before = cards_fill._card(kb, card)
    asked = []
    read = cards_fill._model_pages

    def mark():
        _reread(kb, v.digest, "< private >fixture-private-middle", page=3)

    def pages(*args):
        result = read(*args)
        if when == "read":
            mark()
        return result

    def generate(prompt):
        asked.append(prompt)
        if when == "answer":
            mark()
        return '{"publisher":"Fixture","title":"Alternative heading"}'

    monkeypatch.setattr(cards_fill, "_model_pages", pages)
    monkeypatch.setattr(cards_fill, "model", lambda conn: generate)
    client = start(person=True)
    plan = _preview(client, [card], 1)
    if when == "preview":
        mark()
    response = client.post(URL, json={"cards": [card], "ask": True, "plan": plan})
    assert response.status_code == 409 and response.json()["code"] == "fill_changed"
    assert asked == ([_prompt(*(PAGES[i] + "\n" for i in (0, 1, 3)))] if when == "answer" else [])
    assert cards_fill._card(kb, card) == before
    assert not kb.execute("SELECT 1 FROM card_proposal WHERE atom_id = %s AND origin = 'agent'", (card,)).fetchone()
    assert "fixture-private-middle" not in response.text + caplog.text


@pytest.mark.parametrize("kind", ["text", "ocr", "pdf", "split", "closing"])
def test_private_pages_refuse_the_whole_step_without_exposing_the_text(
        start, kb, store, tmp_path, monkeypatch, caplog, kind):
    hidden = "fixture-hidden"
    if kind == "text":
        v = _text(kb, store, tmp_path / "note.txt", f"Plain < PriVaTe\n>{hidden}</private>")
    else:
        pages = ["First", f"<private>{hidden}", "Other", "Last"]
        if kind == "split":
            pages[1], pages[3] = "<pri", f"vate>{hidden}"
        if kind == "closing":
            pages[1], pages[3] = "Second", f"{hidden}</ private >"
        path = tmp_path / "layer.pdf"
        _pdf(path, pages)
        v = objects.add_file(kb, store, path, agent=PERSON, text=False).version
        if kind == "ocr":
            monkeypatch.setattr(sources, "read_page", lambda file, n: (pages[n - 1], "ocr", len(pages)))
            for n in range(1, 4):
                assert scans.read_page(kb, store, v.object_id, v.n) == (n, 4)
    card = _document(kb, store, v)
    other = _text(kb, store, tmp_path / "other.txt", "No fallback")
    assert cards_fill.second_file(kb, store, card, str(other.object_id), agent=PERSON)
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    client = start(person=True)
    plan = _preview(client, [card], 1)
    for fields in ({"plan": plan}, {}):
        response = client.post(URL, json={"cards": [card], "ask": True, **fields})
        assert response.status_code == 409 and response.json()["code"] == "private_mark"
        assert hidden not in response.text
    assert asked == [] and hidden not in caplog.text


@pytest.mark.parametrize("when", ["preview", "read", "answer"])
def test_a_new_reading_of_the_same_page_is_not_the_confirmed_text(
        start, kb, store, tmp_path, monkeypatch, when):
    v = _text(kb, store, tmp_path / "paper.txt", "Agreed")
    card = _document(kb, store, v)
    asked = []
    read = cards_fill._model_pages

    def pages(*args):
        result = read(*args)
        if when == "read":
            _reread(kb, v.digest, "<private>new reading")
        return result

    def generate(prompt):
        asked.append(prompt)
        if when == "answer":
            _reread(kb, v.digest, "Corrected")
        return '{"publisher":"Unrelated","title":"Do not propose"}'

    monkeypatch.setattr(cards_fill, "_model_pages", pages)
    monkeypatch.setattr(cards_fill, "model", lambda conn: generate)
    client = start(person=True)
    marker = _preview(client, [card], 1)
    if when == "preview":
        _reread(kb, v.digest, "More text, same page")
    response = client.post(URL, json={"cards": [card], "ask": True, "plan": marker})
    assert response.status_code == 409 and response.json()["code"] == "fill_changed"
    assert asked == ([_prompt("Agreed")] if when == "answer" else [])
    assert "publisher" not in cards_fill._card(kb, card)[2]["bib"]
    assert not kb.execute("SELECT 1 FROM card_proposal WHERE atom_id = %s AND origin = 'agent'", (card,)).fetchone()


def test_client_errors_do_not_echo_the_prompt(start, kb, store, tmp_path, monkeypatch, caplog):
    card = _document(kb, store, _text(kb, store, tmp_path / "paper.txt", "Fixture excerpt"))

    def fail(prompt):
        raise RuntimeError(prompt)

    monkeypatch.setattr(cards_fill, "model", lambda conn: fail)
    response = start(person=True).post(URL, json={"cards": [card], "ask": True})
    assert response.status_code == 503 and response.json()["code"] == "agent_failed"
    assert "Fixture excerpt" not in response.text + caplog.text


def _swap(kb, store, card):
    atom, n, payload = cards_fill._card(kb, card)
    body = {k: v for k, v in payload.items() if k != "bib_by"}
    body["sources"] = list(reversed(body["sources"]))
    result = check.submit(kb, store, None, [check.Proposal("atom", body, atom, base_revision=n)], agent=PERSON)
    assert result.state == "approved"


@pytest.mark.parametrize("change", ["version", "order", "access"])
def test_preview_rejects_a_different_file_or_permission_even_with_the_same_count(
        start, kb, store, tmp_path, monkeypatch, change):
    path = tmp_path / "draft.txt"
    v = _text(kb, store, path, "First edition")
    card = _document(kb, store, v)
    other = _text(kb, store, tmp_path / "second.txt", "Second file")
    assert cards_fill.second_file(kb, store, card, str(other.object_id), agent=PERSON)
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    client = start(person=True)
    if change == "access":
        objects.set_agents(kb, v.object_id, True, by=PERSON)
    before = _preview(client, [card], 1)
    if change == "version":
        replacement = _text(kb, store, path, "Second edition")
        assert replacement.object_id == v.object_id and replacement.n == v.n + 1
    elif change == "order":
        _swap(kb, store, card)
    else:
        objects.set_agents(kb, v.object_id, False, by=PERSON)
    after = _preview(client, [card], 1)
    assert after != before
    for token in (before, before, ""):
        response = client.post(URL, json={"cards": [card], "ask": True, "plan": token})
        assert response.status_code == 409 and response.json()["code"] == "fill_changed"
    assert asked == [] and not any(job["kind"] == "fill" for job in doc_jobs.view(kb))
    # A new, explicit press on the refreshed preview. The programs checkbox is not needed for a manual fill.
    body = {"cards": [card], "ask": True, "plan": after}
    contract.check_request(body, "/documents/fill", "post")
    result = contract.check(client.post(URL, json=body), "/documents/fill", "post")
    assert result == {"written": [], "proposal": None}
    expected = {"version": "Second edition", "order": "Second file", "access": "First edition"}
    assert asked == [_prompt(expected[change])]


@pytest.mark.parametrize("change", [
    "add", "legacy_add", "version", "order", "deny", "revoke_restore", "marked", "reread", "same",
])
def test_fill_resumes_only_confirmed_inputs_after_the_first_card(start, kb, store, tmp_path, monkeypatch, change):
    # Drive real job steps here, stopping during the first call, before the runner records its cursor.
    monkeypatch.setattr(app, "_jobs_tick", lambda app: False)
    a = _document(kb, store, _text(kb, store, tmp_path / "a.txt", "Visible A"))
    path = tmp_path / "b.txt"
    v = _text(kb, store, path, "<private>Hidden B" if change == "marked" else "Visible B")
    added_later = change in ("add", "legacy_add")
    b = str(cards_fill.from_identifier(kb, store, "10.1234/absent", agent=PERSON)) if added_later \
        else _document(kb, store, v)
    if change == "order":
        other = _text(kb, store, tmp_path / "third.txt", "Different first file")
        assert cards_fill.second_file(kb, store, b, str(other.object_id), agent=PERSON)
    asked = []

    def generate(prompt):
        asked.append(prompt)
        if len(asked) == 1:
            doc_jobs.stop(kb, job["id"])
        return "{}"

    monkeypatch.setattr(cards_fill, "model", lambda conn: generate)
    client = start(person=True)
    ids = [a, b, a]
    count = 1 if added_later else 2
    marker = _preview(client, ids, count)
    assert asked == []
    body = {"cards": ids, "ask": True, **({} if change == "legacy_add" else {"plan": marker})}
    job = contract.check(client.post(URL, json=body), "/documents/fill", "post")["job"]
    assert job["total"] == count
    params, = kb.execute("SELECT params FROM doc_job WHERE id = %s", (job["id"],)).fetchone()
    assert [i["card"] for i in params["inputs"]] == ([a] if added_later else [a, b])
    assert all(word not in json.dumps(params) for word in ("Visible", "Hidden", ".txt"))
    ctx = SimpleNamespace(store=store, agent=PERSON)
    assert doc_jobs.tick(kb, ctx, budget=5)
    stopped = doc_jobs.view(kb)[0]
    assert stopped["state"] == "stopped" and stopped["done"] == 1 and asked == [_prompt("Visible A")]
    if added_later:
        assert cards_fill.second_file(kb, store, b, str(v.object_id), agent=PERSON)
    elif change == "version":
        assert _text(kb, store, path, "Revised B").n == 2
    elif change == "order":
        _swap(kb, store, b)
    elif change == "reread":
        _reread(kb, v.digest, "<private>New reading")
    elif change in ("deny", "revoke_restore"):
        for mode in (["deny", "service"] if change == "revoke_restore" else ["deny"]):
            rights.choose(kb, PERSON, "catalyst", seen=rights.version(kb, PERSON),
                          crystal=crystals.main_id(kb), mode=mode)
    doc_jobs.resume(kb, job["id"], agent=PERSON)
    assert doc_jobs.interrupted(kb) == 1
    doc_jobs.resume(kb, job["id"], agent=PERSON)
    while (done := doc_jobs.view(kb)[0])["state"] == "running":
        doc_jobs.tick(kb, ctx, budget=5)
    assert done["state"] == "done"
    assert asked == [_prompt("Visible A")] + ([_prompt("Visible B")] if change == "same" else [])
    assert (done["done"], done["failed"]) == (len(asked), count - len(asked))
    if added_later:
        retry = client.post(URL, json={"cards": ids, "ask": True, "plan": marker})
        assert retry.status_code == 409 and asked == [_prompt("Visible A")]


def test_a_stopped_job_without_proof_counts_the_remaining_cards_as_failed(kb, store, tmp_path, monkeypatch):
    card = _document(kb, store, _text(kb, store, tmp_path / "a.txt", "A later file"))
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    job = doc_jobs.start(kb, "fill", params={"cards": [card], "by": PERSON}, total=1, by=PERSON)
    doc_jobs.stop(kb, job["id"])
    doc_jobs.resume(kb, job["id"], agent=PERSON)
    while (done := doc_jobs.view(kb)[0])["state"] == "running":
        doc_jobs.tick(kb, SimpleNamespace(store=store, agent=PERSON), budget=5)
    assert done["state"] == "done" and (done["done"], done["failed"]) == (0, 1)
    assert not asked


@pytest.mark.parametrize("owner", [PERSON, "person:boris"])
def test_only_the_same_personal_service_can_continue_a_fill(
        start, serve, kb, store, tmp_path, monkeypatch, owner):
    tick = app._jobs_tick
    monkeypatch.setattr(app, "_jobs_tick", lambda app: False)
    cards = [_document(kb, store, _text(kb, store, tmp_path / f"{n}.txt", f"Paper {n}")) for n in (1, 2)]
    asked = []

    def generate(prompt):
        asked.append(prompt)
        return '{"publisher":"Fixture","title":"Offered by the fixture"}'

    monkeypatch.setattr(cards_fill, "model", lambda conn: generate)
    client = start(person=True)
    body = {"cards": cards, "ask": True, "plan": _preview(client, cards, 2)}
    job = client.post(URL, json=body).json()["job"]
    path = f"{V1}/documents/jobs/{job['id']}"
    assert client.post(f"{path}/stop").json()["state"] == "stopped"
    if owner != PERSON:
        rights.choose(kb, owner, "catalyst", seen=rights.version(kb, owner),
                      crystal=crystals.main_id(kb), mode="deny")
    restarted = serve({"AMEMO_AGENT": owner})
    session = restarted.get(f"{V1}/session", headers={"Sec-Fetch-Site": "same-origin"})
    assert session.json()["agent"] == owner
    response = restarted.post(f"{path}/continue")
    if owner == PERSON:
        assert response.json()["state"] == "running"
        while doc_jobs.view(kb)[0]["state"] == "running":
            tick(restarted.app)
        assert asked == [_prompt("Paper 1"), _prompt("Paper 2")]
        assert doc_jobs.view(kb)[0]["done"] == 2
    else:
        assert response.status_code == 403 and response.json()["code"] == "forbidden"
        assert doc_jobs.view(kb)[0]["state"] == "stopped"
        # A running row can still have been resumed by the original service on this base.
        assert client.post(f"{path}/continue").json()["state"] == "running"
        assert tick(restarted.app)
        assert doc_jobs.view(kb)[0]["failed"] == 2 and not asked
        assert all("publisher" not in cards_fill._card(kb, card)[2]["bib"] for card in cards)
        assert not kb.execute("SELECT 1 FROM card_proposal WHERE origin = 'agent'").fetchone()


@pytest.mark.parametrize("missing", ["owner", "by", "params", "reading"])
def test_a_new_job_needs_proof_from_the_runner_and_the_row(kb, store, tmp_path, monkeypatch, missing):
    card = _document(kb, store, _text(kb, store, tmp_path / "a.txt", "Agreed"))
    inputs = cards_fill.fill_inputs(kb, store, [card], agent=PERSON)
    if missing == "reading":
        del inputs[0]["reading"]
    params = {"inputs": inputs, **({} if missing == "params" else {"by": PERSON})}
    doc_jobs.start(kb, "fill", params=params, total=1, by=None if missing == "by" else PERSON)
    ctx = SimpleNamespace(store=store, **({} if missing == "owner" else {"agent": PERSON}))
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    monkeypatch.setattr(cards_fill, "_model_pages", lambda *args: pytest.fail("read without proof"))
    assert doc_jobs.tick(kb, ctx, budget=5)
    assert doc_jobs.view(kb)[0]["failed"] == 1 and not asked


@pytest.mark.parametrize("resume", [False, True])
def test_waiting_for_a_model_holds_no_transaction_or_locks_and_does_not_repeat_the_step(
        start, kb, store, tmp_path, monkeypatch, resume):
    tick = app._jobs_tick
    monkeypatch.setattr(app, "_jobs_tick", lambda app: False)
    card = _document(kb, store, _text(kb, store, tmp_path / "paper.txt", "Agreed"))
    ids = [card, str(cards_fill.from_identifier(kb, store, "10.1234/absent", agent=PERSON))]
    client = start(person=True)
    asked, observed = [], []

    def model(conn):
        def generate(prompt):
            asked.append(prompt)
            if len(asked) > 1:
                pytest.fail("the other runner repeated this step")
            observed.append(conn.info.transaction_status)
            observed.append(kb.execute("SELECT count(*) FROM pg_locks WHERE pid = %s AND granted",
                                       (conn.info.backend_pid,)).fetchone()[0])
            # Another runner on the same base can finish a different job, even after stop/continue.
            doc_jobs.stop(kb, job["id"])
            doc_jobs.resume(kb, job["id"], agent=PERSON)
            other = doc_jobs.start(kb, "folder", params={"files": []}, total=0, by=PERSON)
            observed.append(doc_jobs.tick(kb, SimpleNamespace(store=store, agent=PERSON), budget=5))
            observed.append(doc_jobs._row(kb, other["id"])["state"])
            return "{}"
        return generate

    monkeypatch.setattr(cards_fill, "model", model)
    job = client.post(URL, json={"cards": ids, "ask": True, "plan": _preview(client, ids, 1)}).json()["job"]
    if resume:
        doc_jobs.stop(kb, job["id"])
        doc_jobs.resume(kb, job["id"], agent=PERSON)
    assert tick(client.app)
    assert observed == [psycopg.pq.TransactionStatus.IDLE, 0, True, "done"]
    assert asked == [_prompt("Agreed")]
    result = doc_jobs._row(kb, job["id"])
    assert (result["done"], result["failed"]) == (1, 0)


def test_a_lost_runner_does_not_replay_an_uncertain_dispatch(kb, store, tmp_path, monkeypatch):
    ids = [_document(kb, store, _text(kb, store, tmp_path / f"{n}.txt", f"Paper {n}")) for n in (1, 2)]
    inputs = cards_fill.fill_inputs(kb, store, ids, agent=PERSON)
    job = doc_jobs.start(kb, "fill", params={"by": PERSON, "inputs": inputs}, total=2, by=PERSON,
                         cursor={"sending": 0, "pid": -1, "started": "0"})
    assert doc_jobs.interrupted(kb) == 1
    doc_jobs.resume(kb, job["id"], agent=PERSON)
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    assert doc_jobs.tick(kb, SimpleNamespace(store=store, agent=PERSON), budget=5)
    assert asked == [_prompt("Paper 2")]
    result = doc_jobs.view(kb)[0]
    assert (result["state"], result["done"], result["failed"]) == ("done", 1, 1)


def _fill_answer(conn, card):
    bib = cards_fill._card(conn, card)[2]["bib"]
    offers = conn.execute("SELECT fields->'type'->>'value' FROM card_proposal "
                          "WHERE atom_id = %s AND origin = 'agent'", (card,)).fetchall()
    return bib.get("publisher"), offers


@pytest.mark.parametrize("count,position", [(2, 0), (3, 1), (2, 1)])
@pytest.mark.parametrize("disconnect", ["waiting", "before_commit", "committed"])
def test_fill_recovers_the_actual_reserved_step_after_a_disconnect(
        kb, store, tmp_path, monkeypatch, count, position, disconnect):
    cards = [_document(kb, store, _text(kb, store, tmp_path / f"{n}.txt", f"Paper {n}")) for n in range(count)]
    inputs = cards_fill.fill_inputs(kb, store, cards, agent=PERSON)
    job = doc_jobs.start(kb, "fill", params={"by": PERSON, "inputs": inputs}, total=count, by=PERSON)["id"]
    ctx = SimpleNamespace(store=store, agent=PERSON)
    calls = []

    def model(conn):
        def generate(prompt):
            n = len(calls)
            calls.append(prompt)
            if n == position and disconnect == "waiting":
                conn.close()  # delivery happened, no answer can be committed on this connection
            return json.dumps({"publisher": f"Fixture {n}", "type": "book"})
        return generate

    step, applied = doc_jobs.STEPS["fill"], doc_jobs.fill_applied
    observations = []

    def before_commit(conn, job_id, agent, source):
        ok = applied(conn, job_id, agent, source)
        if source["card"] == cards[position] and disconnect == "before_commit":
            observations.append((ok, _fill_answer(conn, cards[position]), _fill_answer(kb, cards[position])))
            conn.close()  # the answer, proposal and advance are all still uncommitted
        return ok

    def after_commit(conn, context, params, cursor):
        result = step(conn, context, params, cursor)
        if cursor == position and disconnect == "committed":
            observations.append(result)
            conn.close()  # real step returned, runner has not reacquired its advisory lock yet
        return result

    monkeypatch.setattr(cards_fill, "model", model)
    monkeypatch.setattr(doc_jobs, "fill_applied", before_commit)
    monkeypatch.setitem(doc_jobs.STEPS, "fill", after_commit)
    worker = db.connect(make_conninfo(kb.info.dsn, password=kb.info.password))
    try:
        assert worker.info.backend_pid != kb.info.backend_pid
        assert doc_jobs.tick(worker, ctx, budget=10)
        assert worker.closed
    finally:
        worker.close()

    committed = disconnect == "committed"
    answer = (f"Fixture {position}", [("book",)])
    if committed:
        assert observations == [(position + 1, True)]
    elif disconnect == "before_commit":
        assert observations == [(True, answer, (None, []))]
    assert calls == [_prompt(f"Paper {n}") for n in range(position + 1)]
    assert _fill_answer(kb, cards[position]) == (answer if committed else (None, []))
    done, failed, cursor = kb.execute("SELECT done, failed, cursor FROM doc_job WHERE id = %s", (job,)).fetchone()
    assert (done, failed) == (position + int(committed), 0)
    if committed:
        assert cursor == position + 1
    else:
        assert cursor["sending"] == position

    assert doc_jobs.interrupted(kb) == 1
    assert doc_jobs.resume(kb, job, agent=PERSON)["state"] == "running"
    for _ in range(10):  # a closing backend can still appear in pg_stat_activity for the first tick
        doc_jobs.tick(kb, ctx, budget=5)
        result = doc_jobs._row(kb, job)
        if result["state"] == "done":
            break
    skipped = int(not committed)
    assert (result["state"], result["done"], result["failed"]) == ("done", count - skipped, skipped)
    assert doc_jobs.resume(kb, job, agent=PERSON)["state"] == "done"
    assert not doc_jobs.tick(kb, ctx, budget=5)
    assert calls == [_prompt(f"Paper {n}") for n in range(count)]
    for n in range(count):
        expected = (None, []) if n == position and skipped else (f"Fixture {n}", [("book",)])
        assert _fill_answer(kb, cards[n]) == expected


def test_parallel_runner_can_finish_the_next_card_before_the_first_runner_returns(kb, store, tmp_path, monkeypatch):
    cards = [_document(kb, store, _text(kb, store, tmp_path / f"{n}.txt", f"Paper {n}")) for n in (1, 2)]
    inputs = cards_fill.fill_inputs(kb, store, cards, agent=PERSON)
    job = doc_jobs.start(kb, "fill", params={"by": PERSON, "inputs": inputs}, total=2, by=PERSON)["id"]
    ctx = SimpleNamespace(store=store, agent=PERSON)
    calls, progress = [], []
    step = doc_jobs.STEPS["fill"]

    def run_next(conn, context, params, cursor):
        result = step(conn, context, params, cursor)
        if conn is not kb and cursor == 0:
            progress.append(doc_jobs._row(kb, job)["done"])
            progress.append(doc_jobs.tick(kb, ctx, budget=5))
            progress.append(doc_jobs._row(kb, job)["done"])
            raise RuntimeError("lost return after commit")
        return result

    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: calls.append(prompt) or "{}")
    monkeypatch.setitem(doc_jobs.STEPS, "fill", run_next)
    with db.connect(make_conninfo(kb.info.dsn, password=kb.info.password)) as first:
        assert doc_jobs.tick(first, ctx, budget=5)
    assert progress == [1, True, 2]
    assert calls == [_prompt("Paper 1"), _prompt("Paper 2")]
    assert kb.execute("SELECT state, done, failed, cursor FROM doc_job WHERE id = %s",
                      (job,)).fetchone() == ("done", 2, 0, 2)


@pytest.mark.parametrize("position", [0, 1], ids=["first", "last"])
@pytest.mark.parametrize("sender", ["committed", "active"])
def test_failed_fill_observation_cannot_replace_the_senders_cursor(
        kb, dsn, store, tmp_path, monkeypatch, caplog, position, sender):
    cards = [_document(kb, store, _text(kb, store, tmp_path / f"{n}.txt", f"Paper {n}")) for n in range(2)]
    inputs = cards_fill.fill_inputs(kb, store, cards, agent=PERSON)
    assert [item["card"] for item in inputs] == cards
    job = doc_jobs.start(kb, "fill", params={"by": PERSON, "inputs": inputs}, total=2, by=PERSON)["id"]
    ctx = SimpleNamespace(store=store, agent=PERSON)
    sending, answer, committed, leave = Event(), Event(), Event(), Event()
    calls, observed = [], []
    step, check_reservation = doc_jobs.STEPS["fill"], doc_jobs._fill_step

    def progress():
        return kb.execute("SELECT state, done, failed, cursor FROM doc_job WHERE id = %s", (job,)).fetchone()

    def generate(prompt):
        n = len(calls)
        calls.append(prompt)
        if n == position:
            sending.set()
            if not answer.wait(10):
                pytest.fail("the observer did not release the model")
        return json.dumps({"publisher": f"Fixture {n}", "type": "book"})

    def send(conn, context, params, cursor):
        result = step(conn, context, params, cursor)
        if cursor == position:
            committed.set()
            # Keep the first runner from taking the next card before the observer checks the row.
            if not leave.wait(10):
                pytest.fail("the observer did not finish")
        return result

    def cancel(*args, **kwargs):
        raise psycopg.errors.QueryCanceled("private diagnostic")

    def observe(conn, context, job_id, params, cursor):
        if conn is kb and not observed:
            # The scheduler has read sending and owns JOBS_LOCK. The sender can still commit its answer.
            if sender == "committed":
                answer.set()
                if not committed.wait(10):
                    pytest.fail("the sender could not commit while the observer held the runner lock")
            observed.append((cursor, progress(), _fill_answer(kb, cards[position])))
            with monkeypatch.context() as fault:
                fault.setattr(conn, "execute", cancel)
                return check_reservation(conn, context, job_id, params, cursor)
        return check_reservation(conn, context, job_id, params, cursor)

    monkeypatch.setattr(cards_fill, "model", lambda conn: generate)
    monkeypatch.setitem(doc_jobs.STEPS, "fill", send)
    monkeypatch.setattr(doc_jobs, "_fill_step", observe)
    with db.connect(dsn) as first, ThreadPoolExecutor(1) as pool:
        assert first.info.backend_pid != kb.info.backend_pid and kb.autocommit
        running = pool.submit(doc_jobs.tick, first, ctx, budget=30)
        try:
            assert sending.wait(10)
            pending = progress()
            reservation = pending[3]
            assert pending[:3] == ("running", position, 0)
            assert reservation["sending"] == position and reservation["pid"] == first.info.backend_pid
            assert first.info.transaction_status == psycopg.pq.TransactionStatus.IDLE
            assert not kb.execute("SELECT 1 FROM pg_locks WHERE pid = %s AND granted",
                                  (first.info.backend_pid,)).fetchone()
            other = doc_jobs.start(kb, "folder", params={"files": []}, total=0, by=PERSON)
            assert doc_jobs.tick(kb, ctx, budget=30)
            assert doc_jobs._row(kb, other["id"])["state"] == "done"
            assert kb.info.transaction_status == psycopg.pq.TransactionStatus.IDLE
            if sender == "committed":
                advanced = ("running", position + 1, 0, position + 1)
                assert observed == [(reservation, advanced, (f"Fixture {position}", [("book",)]))]
                assert progress() == advanced
                assert doc_jobs.interrupted(kb) == 1
            else:
                assert observed == [(reservation, pending, (None, []))]
                assert progress() == pending
                assert not doc_jobs.tick(kb, ctx, budget=5)
                assert progress() == pending
                assert doc_jobs.stop(kb, job)["state"] == "stopped"
            assert caplog.text.count("QueryCanceled") == 1 and "private diagnostic" not in caplog.text
        finally:
            answer.set()
            leave.set()
        assert running.result(timeout=15)

    assert progress() == ("stopped", position + 1, 0, position + 1)
    assert not doc_jobs.tick(kb, ctx, budget=5)
    assert calls == [_prompt(f"Paper {n}") for n in range(position + 1)]
    assert doc_jobs.resume(kb, job, agent=PERSON)["state"] == "running"
    assert doc_jobs.tick(kb, ctx, budget=5)
    assert progress() == ("done", 2, 0, 2)
    assert doc_jobs.resume(kb, job, agent=PERSON)["state"] == "done"
    assert not doc_jobs.tick(kb, ctx, budget=5)
    assert calls == [_prompt("Paper 0"), _prompt("Paper 1")]
    for n, card in enumerate(cards):
        assert _fill_answer(kb, card) == (f"Fixture {n}", [("book",)])


@pytest.mark.parametrize("change", ["preview", "read", "setup", "paused", "model", "same"])
def test_fill_uses_only_the_confirmed_connection(start, kb, store, tmp_path, monkeypatch, change):
    tick = app._jobs_tick
    monkeypatch.setattr(app, "_jobs_tick", lambda app: False)
    monkeypatch.setattr(executors, "available", lambda *args, **kwargs: None)
    asked = []

    def completion(client, model, prompt, env):
        asked.append((client, model, prompt, env.get(accounts.CLAUDE_KEY) == "fixture-first-1234"))
        return "{}"

    monkeypatch.setattr(chat, "completion", completion)
    card = _document(kb, store, _text(kb, store, tmp_path / "paper.txt", "Agreed"))
    ids = [card]
    if change == "paused":
        ids.append(str(cards_fill.from_identifier(kb, store, "10.1234/absent", agent=PERSON)))
    client = start(person=True)
    monkeypatch.setenv(runner.ENV["linker"], "claude-code:claude-opus-5-5")
    first = accounts.add(kb, "claude", "First", "fixture-first-1234")
    second = accounts.add(kb, "claude", "Second", "fixture-second-1234", activate=False)
    plan = _preview(client, ids, 1)
    assert not asked
    if change == "preview":
        accounts.activate(kb, "claude", second)   # same provider, model and masked key hint
    elif change == "model":
        kb.execute("UPDATE maintenance_state SET cards_model = 'claude-code:claude-sonnet-5-5'")
    elif change == "read":
        read = cards_fill._model_pages

        def remove(*args):
            pages = read(*args)
            accounts.remove(kb, "claude", first)
            return pages

        monkeypatch.setattr(cards_fill, "_model_pages", remove)
    elif change == "setup":
        resolve = cards_fill.model

        def switch(conn):
            accounts.activate(kb, "claude", second)
            generate = resolve(conn)
            accounts.activate(kb, "claude", first)
            return generate

        monkeypatch.setattr(cards_fill, "model", switch)
    response = client.post(URL, json={"cards": ids, "ask": True, "plan": plan})
    if change == "paused":
        job = response.json()["job"]
        params = kb.execute("SELECT params FROM doc_job WHERE id = %s", (job["id"],)).fetchone()[0]
        assert all(value not in json.dumps(params) for value in (first, "fixture-first", "Agreed"))
        doc_jobs.stop(kb, job["id"])
        accounts.activate(kb, "claude", second)
        doc_jobs.resume(kb, job["id"], agent=PERSON)
        assert tick(client.app)
        assert doc_jobs.view(kb)[0]["failed"] == 1 and not asked
    elif change in ("same", "setup"):
        assert response.status_code == 200
        assert asked == [("claude-code", "claude-opus-5-5", _prompt("Agreed"), True)]
    else:
        assert response.status_code == 409 and response.json()["code"] == "fill_changed"
        assert not asked


@pytest.mark.parametrize("change", ["missing", "replacement"])
def test_broken_pdf_is_skipped_twice_but_a_later_change_still_invalidates_the_plan(
        start, kb, store, tmp_path, monkeypatch, change):
    path = tmp_path / "broken.pdf"
    path.write_bytes(b"%PDF-1.4 garbage")  # test_sources.test_extract_pages
    version = objects.add_file(kb, store, path, agent=PERSON).version
    card = _document(kb, store, version)
    assert kb.execute("SELECT page, text FROM object_text WHERE digest = %s", (version.digest,)).fetchall() == [(0, "")]
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    client = start(person=True)
    for _ in range(2):
        body = {"cards": [card], "ask": True, "plan": _preview(client, [card], 1)}
        response = client.post(URL, json=body)
        assert response.status_code == 422 and response.json()["code"] == "not_readable"
    ids = [card, str(cards_fill.from_identifier(kb, store, "10.1234/absent", agent=PERSON))]
    job = client.post(URL, json={"cards": ids, "ask": True, "plan": _preview(client, ids, 1)}).json()["job"]
    assert _wait(client, job["id"])["failed"] == 1
    if change == "missing":
        path.unlink()
    else:
        path.write_bytes(b"%PDF-1.4 changed")
    response = client.post(URL, json=body)
    assert response.status_code == 409 and response.json()["code"] == "fill_changed"
    assert asked == []


def test_a_matching_unreadable_pdf_cannot_prove_the_last_page(start, kb, store, tmp_path, monkeypatch):
    path = tmp_path / "older.pdf"
    path.write_bytes(b"%PDF-1.4 garbage")
    version = objects.add_file(kb, store, path, agent=PERSON, text=False).version
    card = _document(kb, store, version)
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    client = start(person=True)
    response = client.post(URL, json={"cards": [card], "ask": True, "plan": _preview(client, [card], 1)})
    assert response.status_code == 422 and response.json()["code"] == "not_readable" and not asked
    for page in (1, 2, 3):
        kb.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, %s, %s, 'ocr')",
                   (version.digest, page, f"OCR {page}"))
    response = client.post(URL, json={"cards": [card], "ask": True, "plan": _preview(client, [card], 1)})
    assert response.status_code == 200 and asked == [_prompt("OCR 1", "OCR 2")]


@pytest.mark.parametrize("change", ["missing", "different_bytes", "removed_during_read"])
def test_no_new_or_missing_pdf_during_a_read(start, kb, store, tmp_path, monkeypatch, change):
    path = tmp_path / "paper.pdf"
    _pdf(path, ["one", "two", "private", "four"])
    v = objects.add_file(kb, store, path, agent=PERSON, text=False).version
    card = _document(kb, store, v)
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    client = start(person=True)
    plan = _preview(client, [card], 1)
    read = Path.read_bytes

    def replace(file):
        data = read(file)
        if file != path:
            return data
        if change == "different_bytes":
            return data + b"changed"
        file.unlink()
        return data

    if change == "missing":
        path.unlink()
        _preview(client, [card], 0)
    else:
        monkeypatch.setattr(Path, "read_bytes", replace)
    response = client.post(URL, json={"cards": [card], "ask": True, "plan": plan})
    assert response.status_code == 409 and response.json()["code"] == "fill_changed"
    assert asked == []


def test_revoking_access_while_reading_stops_the_single_press(start, kb, store, tmp_path, monkeypatch):
    card = _document(kb, store, _text(kb, store, tmp_path / "paper.txt", "Private after the read"))
    asked = []
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    client = start(person=True)
    marker = _preview(client, [card], 1)
    read = cards_fill._model_pages

    def revoke(*args):
        pages = read(*args)
        rights.choose(kb, PERSON, "catalyst", seen=rights.version(kb, PERSON),
                      crystal=crystals.main_id(kb), mode="deny")
        return pages

    monkeypatch.setattr(cards_fill, "_model_pages", revoke)
    response = client.post(URL, json={"cards": [card], "ask": True, "plan": marker})
    assert response.status_code == 409 and response.json()["code"] == "fill_changed"
    _preview(client, [card], 0)
    assert asked == []


@pytest.mark.parametrize("change", ["deny", "read", "restore", "retired"])
@pytest.mark.parametrize("batch", [False, True])
def test_the_file_query_catches_a_change_after_the_last_policy_read(
        start, kb, store, tmp_path, monkeypatch, change, batch):
    monkeypatch.setattr(app, "_jobs_tick", lambda app: False)
    card = _document(kb, store, _text(kb, store, tmp_path / "paper.txt", "Agreed pages"))
    ids = [card]
    if batch:
        ids.append(str(cards_fill.from_identifier(kb, store, "10.1234/absent", agent=PERSON)))
    other = crystals.create(kb, "Visible elsewhere", agent=PERSON)["id"]
    asked = []
    read, policy_for = cards_fill._model_pages, policy.policy_for
    ready = changed = False

    def pages(*args):
        nonlocal ready
        result = read(*args)
        ready = True
        return result

    def between(conn, owner):
        nonlocal changed
        result = policy_for(conn, owner)
        if ready and not changed:
            assert conn is not kb and owner == PERSON
            changed = True
            if change == "retired":
                # The target still has service. The set embedded in visibility.sql has gone stale.
                crystals.merge(kb, other, crystals.main_id(kb), agent=owner)
            else:
                for mode in (["deny", "service"] if change == "restore" else [change]):
                    rights.choose(kb, owner, "catalyst", seen=rights.version(kb, owner),
                                  crystal=crystals.main_id(kb), mode=mode)
        return result

    monkeypatch.setattr(cards_fill, "_model_pages", pages)
    monkeypatch.setattr(policy, "policy_for", between)
    monkeypatch.setattr(cards_fill, "model", lambda conn: lambda prompt: asked.append(prompt) or "{}")
    client = start(person=True)
    response = client.post(URL, json={"cards": ids, "ask": True, "plan": _preview(client, ids, 1)})
    if batch:
        job = response.json()["job"]
        doc_jobs.stop(kb, job["id"])
        doc_jobs.resume(kb, job["id"], agent=PERSON)
        with client.app.state.pool.connection() as conn:
            assert doc_jobs.tick(conn, SimpleNamespace(store=store, agent=PERSON), budget=5)
        assert doc_jobs.view(kb)[0]["failed"] == 1
    else:
        assert response.status_code == 409 and response.json()["code"] == "fill_changed"
    assert changed and asked == []


def test_an_outer_visibility_or_write_limit_cannot_be_widened_by_the_fill(kb, store, tmp_path):
    card = _document(kb, store, _text(kb, store, tmp_path / "paper.txt", "Not for this operation"))
    home = crystals.main_id(kb)
    [source] = cards_fill.fill_inputs(kb, store, [card], agent=PERSON)
    asked = []
    for limit in (visibility.using([]), visibility.using([home], atoms=[]),
                  rights.using(kb, rights.Rights(("catalyst",), frozenset({home}), frozenset())),
                  kb.transaction()):
        with limit, pytest.raises(cards_fill.Refused) as exc:
            cards_fill.ask(kb, store, card, agent=PERSON, generate=lambda prompt: asked.append(prompt) or "{}",
                           confirmed=source)
        assert exc.value.code == "fill_changed"
    assert not asked


def test_revoking_during_generation_discards_the_answer(start, kb, store, tmp_path, monkeypatch):
    card = _document(kb, store, _text(kb, store, tmp_path / "paper.txt", "Agreed pages"))
    asked = []

    def generate(prompt):
        asked.append(prompt)
        rights.choose(kb, PERSON, "catalyst", seen=rights.version(kb, PERSON),
                      crystal=crystals.main_id(kb), mode="deny")
        return '{"publisher":"Unrelated","title":"Do not propose"}'

    monkeypatch.setattr(cards_fill, "model", lambda conn: generate)
    client = start(person=True)
    response = client.post(URL, json={"cards": [card], "ask": True, "plan": _preview(client, [card], 1)})
    assert response.status_code == 409 and response.json()["code"] == "fill_changed"
    assert asked == [_prompt("Agreed pages")]
    assert "publisher" not in cards_fill._card(kb, card)[2]["bib"]
    assert not kb.execute("SELECT 1 FROM card_proposal WHERE atom_id = %s AND origin = 'agent'", (card,)).fetchone()


def test_a_replacement_during_generation_gets_neither_fields_nor_offers(start, kb, store, tmp_path, monkeypatch):
    path = tmp_path / "paper.txt"
    card = _document(kb, store, _text(kb, store, path, "Agreed pages"))
    asked = []

    def model(conn):
        def generate(prompt):
            asked.append(prompt)
            assert conn.info.transaction_status == psycopg.pq.TransactionStatus.IDLE
            assert _text(kb, store, path, "New pages").n == 2
            return json.dumps({"publisher": "Unrelated", "title": "Should not be proposed"})
        return generate

    monkeypatch.setattr(cards_fill, "model", model)
    client = start(person=True)
    marker = _preview(client, [card], 1)
    response = client.post(URL, json={"cards": [card], "ask": True, "plan": marker})
    assert response.status_code == 409 and response.json()["code"] == "fill_changed"
    assert asked == [_prompt("Agreed pages")]
    assert "publisher" not in cards_fill._card(kb, card)[2]["bib"]
    assert not kb.execute("SELECT 1 FROM card_proposal WHERE atom_id = %s AND origin = 'agent'", (card,)).fetchone()
