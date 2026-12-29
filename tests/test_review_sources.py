"""Пересмотр при новой версии объекта (разд. 8.8 спецификации подпроекта 3): objects.ingest новой версии файла
ставит пункты source_changed текущим и ждущим решения ревизиям со ссылкой на старую версию."""
import threading
import time

import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from amemo import check, db, objects, records, review
from amemo.check import Proposal, level4
from check_support import CHECK_PACK, atom, entity, source_md

AUTHOR = "model:writer"
PERSON = "person:ann"
NOTE = "Заметки/заметка.md"
V1 = "# Узел\n\n## Кронштейн\n\nКронштейн КБ-14 крепится анкером.\n"
V2 = "# Узел\n\n## Кронштейн\n\nКронштейн КБ-16 крепится двумя анкерами.\n"
V3 = "# Узел\n\n## Кронштейн\n\nКронштейн КБ-18 крепится тремя анкерами.\n"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def write(docs, text: str) -> None:
    (docs / NOTE).write_text(text, encoding="utf-8")


def new_version(kb, store, docs, text: str) -> objects.Version:
    write(docs, text)
    return objects.ingest(kb, store, docs, NOTE, agent=PERSON)


def send(conn, store, docs, body, record_id=None, agent=AUTHOR) -> check.Submitted:
    target = "entity" if "entity_class" in body else "atom"
    result = check.submit(conn, store, docs, [Proposal(target, body, record_id)], agent=agent)
    assert result.state == "approved", result.report["issues"]
    return result


def note_atom(label="@a", **kw) -> dict:
    return atom(label, sources=[source_md(NOTE, "Кронштейн КБ-14 крепится анкером")], **kw)


def note_entity(label="@e") -> dict:
    """Бывший объект тоже может цитировать файл."""
    return entity(label, cls="project", sources=[source_md(NOTE, "Кронштейн КБ-14 крепится анкером")])


def changed(kb, revision_id) -> list[tuple]:
    """Пункты source_changed ревизии: (состояние, details, changeset_id, created_by)."""
    return kb.execute("SELECT state, details, changeset_id, created_by FROM review_item "
                      "WHERE atom_revision_id = %s AND reason = 'source_changed' "
                      "ORDER BY created_at, id", (revision_id,)).fetchall()


def test_new_version_queues_current_atom_and_object(kb, store, docs):
    write(docs, V1)
    a = send(kb, store, docs, note_atom()).records[0]
    e = send(kb, store, docs, note_entity()).records[0]
    v2 = new_version(kb, store, docs, V2)
    assert v2.n == 2
    expected = {"objects": [{"object": v2.ref, "from": [1], "to": 2}]}
    for rec in (a, e):
        assert changed(kb, rec["revision_id"]) == [("queued", expected, None, PERSON)]
    items = review.items(kb, reason="source_changed")
    assert {(i["target"], i["record_id"]) for i in items} == {("atom", a["record_id"]), ("atom", e["record_id"])}


def test_changed_quotes_leave_out_a_quote_that_still_stands(kb, store, docs, monkeypatch):
    from amemo import api, sources

    note = new_version(kb, store, docs, V1)
    new_version(kb, store, docs, V2)
    monkeypatch.setattr(review, "_version_text", lambda *args: sources.DocText.of([V2]))
    one = {"object": note.ref, "object_version": 1, "page": 1}
    cited = [{**one, "quote": "Кронштейн"}, {**one, "quote": "КБ-14"}]
    changes = api._changed_quotes(kb, [{"object": str(note.object_id)}], cited)
    assert [(q["quote"], q["version"]) for q in changes] == [("КБ-14", 2)]


def test_an_edit_of_the_label_preserves_a_decomposed_quote(kb, store, docs):
    quote = "Кронштеи\u0306н КБ-14 крепится анкером."
    write(docs, V1.replace("Кронштейн КБ-14 крепится анкером.", quote))
    body = atom("@a", sources=[source_md(NOTE, quote)])
    first = send(kb, store, docs, body, agent=PERSON).records[0]
    edited = {**body, "label": {"ru": "Крепление кронштейна"}}
    result = send(kb, store, docs, edited, first["record_id"], agent=PERSON)
    assert result.records[0]["status"] == "verified"
    assert not any(q["reason"] == "semantic" for q in result.queued)


@pytest.mark.parametrize("author", [PERSON, AUTHOR])
def test_correcting_a_quote_requires_a_fresh_comparison(kb, store, docs, author):
    write(docs, V1)
    first = send(kb, store, docs, note_atom(), agent=author).records[0]
    new_version(kb, store, docs, V2)
    quote = "Кронштейн КБ-16 крепится двумя анкерами."
    corrected = atom("@a", label={"ru": quote}, sources=[source_md(NOTE, quote)])
    result = send(kb, store, docs, corrected, first["record_id"], agent=PERSON)
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (first["record_id"],)).fetchone() == ("draft",)
    assert any(q["reason"] == "semantic" for q in result.queued)


@pytest.mark.parametrize("path", ["arrived", "upgrade", "new", "old"])
def test_moved_quote_and_unquoted_source_need_no_question(kb, store, docs, monkeypatch, path):
    from amemo import api, care, document_list, sources, visibility

    v1 = new_version(kb, store, docs, V1)
    bare = send(kb, store, docs, atom("@a", sources=[source_md(NOTE)])).records[0]
    quote = "Кронштейн КБ-14 крепится анкером."
    pin = {"object": v1.ref, "object_version": 1, "digest": v1.digest, "quote": quote,
           "selectors": [{"type": "page", "value": "1"}]}
    rec = records.commit(kb, [records.Item("atom", {"kind": "note", "label": {"ru": "Анкер"}, "sources": [pin]})],
                         agent=PERSON).revisions[0]
    new_version(kb, store, docs, V2)
    assert changed(kb, bare["revision_id"]) == []
    monkeypatch.setattr(review, "_version_text",
                        lambda _, oid, n: sources.DocText.of([V1] if n == 1 else ["Предисловие", V1]))
    if path == "old":
        from amemo import moved as files

        monkeypatch.setattr(objects, "extraction", lambda *args: None)
        files.arrived(kb, store, v1.digest)
    elif path == "new":
        new_version(kb, store, docs, V3)
    elif path == "upgrade":
        import uuid

        from amemo.maintenance import old_queue

        with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
            assert old_queue._changed(kb, uuid.UUID(int=0))[0] == 1
    else:
        assert review.settle_changed(kb, v1.object_id, 2) == 1
    assert changed(kb, rec.revision_id)[0][0] == "obsolete"
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        assert not any(line["code"] == "changed" for line in care.lines(kb))
        assert not any(row.get("changed") for row in document_list.rows(kb, store)["items"])
        [moved] = api._sources(kb, "atom", rec.revision_id, current=True)
        assert moved["object_version"] == (3 if path == "new" else 2)
        assert (moved["page"], moved["selectors"][0]["value"]) == (2, "2")
        assert api._sources(kb, "atom", rec.revision_id)[0]["object_version"] == 1


@pytest.mark.parametrize(("old", "new", "text", "page", "expected"), [
    (["1/200", "1/200"], ["1/250", "1/200"], "1/200", 1, None),
    (["x", "1/200", "1/200"], ["front", "x", "1/250", "1/200"], "1/200", 2, None),
    (["x", "1/200", "1/200"], ["front", "x", "1/200", "1/200"], "1/200", 2, 3),
    (["x", "1/200", "end"], ["1/200", "end"], "1/200", 2, 1),
    (["old words", "other"], ["changed", "new words"], "words", 1, 2),
    (["1/20"], ["1/200"], "1/20", 1, None),
    (["нагрузка 1"], ["нагрузка 1,2"], "нагрузка 1", 1, None),
    (["нагрузка 1"], ["нагрузка 1 200"], "нагрузка 1", 1, None),
    (["old a", "old quote"], ["new a", "new quote", "new b"], "quote", 2, 2),
    ([""] * 4 + ["quote"], [""] * 4 + ["quote"], "quote",
     {"page": 5, "verdict": "moved", "selectors": [{"type": "page", "value": "3"}]}, 5),
    # одно из двух повторений пропало: неясно, которое
    (["old quote", "old quote"], ["new quote", "new a", "new b"], "quote", 1, None),
    # соседнее повторение не прикрывает изменённое значение
    (["h1 x", "h1 a 1/200", "h1 b 1/200"], ["h2 front", "h2 x", "h2 a 1/250", "h2 b 1/200"], "1/200", 2, None),
    (["x", "a 1/200", "b 1/200", "y"], ["x", "a 1/250", "c", "b 1/200 y"], "1/200", 2, None),
    (["x 600", "step 600"], ["front", "x 600", "step 400"], "600", 2, None),
    (["h1 x 600", "h1 step 600"], ["h2 front", "h2 x 600", "h2 step 400"], "600", 2, None),
    (["шаг 600", "y"], ["шаг 400", "y", "ось 600"], "600", 1, None),
    (["x", "old 1/200", "old 1/200"], ["front", "x", "new 1/200", "new 1/250"], "1/200", 3, None),
    # страницу узнаём по словам, хотя колонтитул сменился везде
    (["h1 a b", "h1 шаг 600 мм", "h1 c d"], ["h2 z", "h2 a b", "h2 шаг 600 мм", "h2 c d"], "600", 2, 3),
    # длинная цитата могла уйти на соседнюю страницу
    (["a b c Прогиб не больше 1/200", "d"], ["a b c", "Прогиб не больше 1/200 d"], "Прогиб не больше 1/200", 1, 2),
    (["a Прогиб не больше 1/200", "b Прогиб не больше 1/200"], ["a", "b Прогиб не больше 1/200"],
     "Прогиб не больше 1/200", 1, None),
    # отрезанная цитата на неизменной странице стоит; дописанное число — уже другое
    (["Кронштейн КБ-14 250 мм", "a"], ["Кронштейн КБ-14 250 мм", "b"], "Кронштейн КБ-14", 1, 1),
    (["Кронштейн КБ-14 250 мм и болт"], ["Кронштейн КБ-14 250 мм или болт"], "Кронштейн КБ-14", 1, 1),
    (["длина 12"], ["длина 12 500"], "длина 12", 1, None),
    (["зазор 5–10 мм тут"], ["зазор 5–10 мм там"], "10 мм", 1, 1),
    (["зазор 5–10 мм тут"], ["зазор 15–10 мм там"], "10 мм", 1, None),
    # без номера страницы стоять должно каждое место
    (["a 600", "b"], ["a 600", "c"], "600", None, 1),
    (["a 600 x", "b 600 y"], ["a 600 x", "b 400 y"], "600", None, None),
    (["old quote"], ["new a", "new quote", "more quote"], "quote", 1, None),
    (["café"], ["cafe\u0301"], "café", 1, 1),
    ([], ["quote"], "quote", 1, None),
    ([], ["a longer passage"], "a longer passage", 1, 1),
    ([], ["other", "a longer passage"], "a longer passage", 1, None),
    (["КБ-14"], ["КБ-140"], "КБ-14", 1, None),
    (["5"], ["0,5"], "5", 1, None),
    (["5"], ["−5"], "5", 1, None),
    (["1"], ["1 200"], "1", 1, None),
    (["200"], ["1 200"], "200", 1, None),
    ([], ["other", "x"], "x", 1, None),
    (["x"], [], "x", 1, None),
])
def test_a_quote_stands_on_its_page_or_has_one_clear_move(old, new, text, page, expected):
    cited = review.cited_page(page) if isinstance(page, dict) else page
    assert review.quote_page(old, new, text, cited) == expected


def test_the_checked_page_takes_precedence_over_the_printed_page(kb, store, docs, monkeypatch):
    from amemo import sources

    v = new_version(kb, store, docs, V1)
    quote = "Кронштейн КБ-14 крепится анкером."
    pin = {"object": v.ref, "object_version": 1, "digest": v.digest, "quote": quote,
           "selectors": [{"type": "page", "value": "3"}]}
    rec = records.commit(kb, [records.Item("atom", {"kind": "note", "label": {"ru": "Анкер"}, "sources": [pin]})],
                         agent=PERSON).revisions[0]
    kb.execute("UPDATE source SET verdict = 'moved', page = 5, anchor = quote, checked_at = now() "
               "WHERE atom_revision_id = %s", (rec.revision_id,))
    monkeypatch.setattr(review, "_version_text", lambda *_: sources.DocText.of([""] * 4 + [quote]))
    new_version(kb, store, docs, V2)
    assert changed(kb, rec.revision_id) == []
    assert kb.execute("SELECT page FROM doc_quote_location").fetchall() == [(5,)]


def test_an_uncited_repetition_cannot_hide_a_changed_number(kb, store, docs, monkeypatch):
    from amemo import api, sources

    file = new_version(kb, store, docs, V1)
    new_version(kb, store, docs, V2)

    def pages(_, oid, n):
        lines = [str(i) for i in range(1, 10)]
        lines[4] = "Span 1/200." if n == 1 else "Span 1/250."
        lines[8] = "Span 1/200."
        return sources.DocText.of(lines)

    monkeypatch.setattr(review, "_version_text", pages)
    cited = [{"object": file.ref, "object_version": 1, "page": 5, "quote": "1/200"}]
    [change] = api._changed_quotes(kb, [{"object": str(file.object_id)}], cited)
    assert (change["page"], change["anchor"]) == (5, "1/250")


def test_a_repeated_quote_on_another_cited_page_cannot_cover_a_change(kb, store, docs, monkeypatch):
    from amemo import api, sources

    note = new_version(kb, store, docs, V1)
    new_version(kb, store, docs, V2)
    before, after = "Span 1/200.", "Span 1/250."
    monkeypatch.setattr(review, "_version_text",
                        lambda _, oid, n: sources.DocText.of([before, after if n == 2 else before]))
    cited = [{"object": note.ref, "object_version": 1, "page": p, "position": p + 1, "quote": "1/200"}
             for p in (1, 2)]
    [change] = api._changed_quotes(kb, [{"object": str(note.object_id)}], cited)
    assert (change["position"], change["page"], change["anchor"]) == (3, 2, "1/250")


def test_a_short_number_needs_the_same_words_on_the_same_page():
    from amemo import api, sources

    before = sources.DocText.of(["Прогиб — 1/200 пролёта."])
    line = "Прогиб — 1/250 пролёта."
    assert api._changed_number(before, sources.DocText.of([line]), 1, "1/200") == "1/250"
    assert api._changed_number(before, sources.DocText.of([line + "\n" + line]), 1, "1/200") is None
    before = sources.DocText.of(["Давление −1 200,5 кПа."])
    after = sources.DocText.of(["Давление −1\u202f300,5 кПа."])
    assert api._changed_number(before, after, 1, "−1 200,5") == "−1\u202f300,5"


def test_pending_edit_on_old_version_is_queued_too(kb, store, docs):
    write(docs, V1)
    first = send(kb, store, docs, note_atom()).records[0]
    records.set_status(kb, "atom", first["record_id"], "verified", agent=PERSON)
    edit = send(kb, store, docs, note_atom(summary_plain={"ru": "Кронштейн держится на анкере."}),
                first["record_id"]).records[0]
    assert edit["review_state"] == "pending"
    v2 = new_version(kb, store, docs, V2)
    expected = {"objects": [{"object": v2.ref, "from": [1], "to": 2}]}
    assert [d for _, d, _, _ in changed(kb, edit["revision_id"])] == [expected]
    assert [d for _, d, _, _ in changed(kb, first["revision_id"])] == [expected]


def test_only_the_record_whose_quote_left_the_text_is_asked_about(kb, store, docs):
    """Одна заметка, две записи: чья цитата стоит и в новой версии, о той вопроса нет."""
    joint = "\nШов заполняют герметиком.\n"
    write(docs, V1 + joint)
    gone = send(kb, store, docs, atom("@a", sources=[source_md(NOTE, "Кронштейн КБ-14 крепится анкером")])).records[0]
    stays = send(kb, store, docs, atom("@b", label={"ru": "Чем закрыт шов"}, summary_plain={"ru": "Герметиком."},
                                       sources=[source_md(NOTE, "Шов заполняют герметиком")])).records[0]
    new_version(kb, store, docs, V2 + joint)
    assert [st for st, *_ in changed(kb, gone["revision_id"])] == ["queued"]
    assert "queued" not in [st for st, *_ in changed(kb, stays["revision_id"])]
    # следующая версия вернула первую цитату: вопрос отпал сам
    new_version(kb, store, docs, V1 + joint + "\nПроверено весной.\n")
    assert "queued" not in [st for st, *_ in changed(kb, gone["revision_id"])]


@pytest.mark.parametrize("retired", ["rejected", "deprecated", "superseded"])
def test_closed_record_is_skipped(kb, store, docs, retired):
    write(docs, V1)
    rec = send(kb, store, docs, note_atom()).records[0]
    records.set_status(kb, "atom", rec["record_id"], retired, agent=PERSON)
    new_version(kb, store, docs, V2)
    assert changed(kb, rec["revision_id"]) == []


def test_old_revision_is_not_queued(kb, store, docs):
    """Ревизия, которая уже не текущая и не ждёт решения, — не вопрос: пересматривается текущая."""
    write(docs, V1)
    first = send(kb, store, docs, note_atom()).records[0]
    second = send(kb, store, docs, note_atom(summary_plain={"ru": "Кронштейн держится на анкере."}),
                  first["record_id"]).records[0]
    new_version(kb, store, docs, V2)
    assert changed(kb, first["revision_id"]) == []
    assert len(changed(kb, second["revision_id"])) == 1


def test_repeated_ingest_and_third_version_do_not_duplicate(kb, store, docs):
    write(docs, V1)
    rec = send(kb, store, docs, note_atom()).records[0]
    v2 = new_version(kb, store, docs, V2)
    again = objects.ingest(kb, store, docs, NOTE, agent=PERSON)
    assert (again.n, again.created) == (2, False)
    assert len(changed(kb, rec["revision_id"])) == 1
    v3 = new_version(kb, store, docs, V3)
    assert v3.n == 3
    [(st, details, _, _)] = changed(kb, rec["revision_id"])
    assert st == "queued" and details == {"objects": [{"object": v2.ref, "from": [1], "to": 2}]}


@pytest.mark.parametrize(("both", "catalyst"), [(False, False), (True, False), (False, True)])
def test_answered_file_stays_answered_when_another_changes(kb, store, docs, both, catalyst):
    from amemo import api, authorship, care, document_list, visibility
    from maintenance_support import run_id

    other = "Заметки/вторая.md"
    write(docs, V1)
    (docs / other).write_text(V1 + "\nSecond", encoding="utf-8")
    quote = "Кронштейн КБ-14 крепится анкером"
    body = atom("@a", sources=[source_md(NOTE, quote), source_md(other, quote)])
    rec = send(kb, store, docs, body, agent=AUTHOR if catalyst else PERSON).records[0]
    first = new_version(kb, store, docs, V2)
    if both:
        (docs / other).write_text(V2 + "\nSecond", encoding="utf-8")
        objects.ingest(kb, store, docs, other, agent=PERSON)
    question = review.items(kb, reason="source_changed")[0]["id"]
    if catalyst:
        objects.text(kb, store, first.object_id, first.n)
        review.resolve(kb, question, "confirmed", agent=authorship.KEEPER_AGENT, confidence=0.95,
                       run_id=run_id(kb, "verifier"))
    else:
        review.resolve(kb, question, "confirmed", agent=PERSON)
    if both:
        assert not review._stale_sources(kb, "atom", rec["revision_id"])
    (docs / other).write_text((V3 if both else V2) + "\nSecond", encoding="utf-8")
    second = objects.ingest(kb, store, docs, other, agent=PERSON)
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        [item] = review.items(kb, state="queued", reason="source_changed")
        [line] = [line for line in care.lines(kb) if line["code"] == "changed"]
        assert line["count"] == 1
        rows = document_list.rows(kb, store)["items"]
        assert not any(row["changed"] for row in rows if row["object"] == str(first.object_id))
        [change] = api.review_item(kb, item["id"])["changed_quotes"]
        assert change["object"] == str(second.object_id)
        assert [x[0] for x in review._stale_sources(kb, "atom", rec["revision_id"])] == [second.object_id]


def test_only_the_version_shown_before_the_answer_is_confirmed(kb, store, docs):
    from amemo import api, visibility

    write(docs, V1)
    rec = send(kb, store, docs, note_atom()).records[0]
    v2 = new_version(kb, store, docs, V2)
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        [item] = review.items(kb, state="queued", reason="source_changed")
        [quote] = api.review_item(kb, item["id"])["changed_quotes"]
    shown = [{"object": quote["object"], "version": quote["version"]}]
    assert shown == [{"object": str(v2.object_id), "version": 2}]
    v3 = new_version(kb, store, docs, V3)
    result = api.review_resolve(kb, item["id"], agent=PERSON, outcome="confirmed", shown_files=shown)
    assert kb.execute("SELECT object_id, version FROM doc_quote_answer WHERE answer = %s",
                      (result["verification_id"],)).fetchall() == [(v2.object_id, 2)]
    [again] = result["queued"]
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        [change] = api.review_item(kb, again)["changed_quotes"]
    assert (change["object"], change["version"]) == (str(v3.object_id), 3)
    assert [s for s, *_ in changed(kb, rec["revision_id"])] == ["done", "queued"]


def test_third_version_after_decision_queues_again(kb, store, docs):
    """Решённый пункт — уже не открытый: следующая версия ставит новый вопрос."""
    write(docs, V1)
    rec = send(kb, store, docs, note_atom()).records[0]
    new_version(kb, store, docs, V2)
    [(item_id,)] = kb.execute("SELECT id FROM review_item WHERE atom_revision_id = %s AND reason = 'source_changed'",
                              (rec["revision_id"],)).fetchall()
    review.resolve(kb, item_id, "confirmed", agent=PERSON)
    v3 = new_version(kb, store, docs, V3)
    states = [(st, d) for st, d, _, _ in changed(kb, rec["revision_id"])]
    assert states[0][0] == "done"
    assert states[1] == ("queued", {"objects": [{"object": v3.ref, "from": [1], "to": 3}]})


def test_revision_on_new_version_makes_item_obsolete(kb, store, docs):
    write(docs, V1)
    rec = send(kb, store, docs, note_atom()).records[0]
    new_version(kb, store, docs, V2)
    [(item_id,)] = kb.execute("SELECT id FROM review_item WHERE atom_revision_id = %s AND reason = 'source_changed'",
                              (rec["revision_id"],)).fetchall()
    new = send(kb, store, docs, atom("@a", sources=[source_md(NOTE, "Кронштейн КБ-16 крепится двумя анкерами")]),
               rec["record_id"]).records[0]
    assert kb.execute("SELECT object_version FROM source WHERE atom_revision_id = %s",
                      (new["revision_id"],)).fetchone()[0] == 2
    assert kb.execute("SELECT state FROM review_item WHERE id = %s", (item_id,)).fetchone()[0] == "obsolete"
    assert changed(kb, new["revision_id"]) == []


def test_several_sources_on_old_versions(kb, store, docs):
    """Источники одной ревизии на разные старые версии (на v1 — два): в from — каждая один раз, по возрастанию."""
    write(docs, V1)
    v1 = objects.ingest(kb, store, docs, NOTE, agent=PERSON)
    v2 = new_version(kb, store, docs, V2)
    srcs = [{"object": v.ref, "object_version": v.n, "digest": v.digest,
             "selectors": [{"type": "heading", "value": "Кронштейн"}]} for v in (v2, v1, v1)]
    srcs[0]["quote"] = "Кронштейн КБ-16 крепится двумя анкерами."
    srcs[2]["quote"] = "Кронштейн КБ-14 крепится анкером."
    rec = send(kb, store, docs, atom("@a", sources=srcs)).records[0]
    v3 = new_version(kb, store, docs, V3)
    details = [d for _, d, _, _ in changed(kb, rec["revision_id"])]
    # submit поставил пункт сам (ссылка на v1 при последней v2) в той же форме; v3 его не дублирует и не меняет
    assert details == [{"objects": [{"object": v1.ref, "from": [1], "to": 2}]}]
    review.resolve(kb, review.items(kb, reason="source_changed")[0]["id"], "confirmed", agent=PERSON)
    write(docs, V3 + "\nДобавлено.\n")
    v4 = objects.ingest(kb, store, docs, NOTE, agent=PERSON)
    [last] = [d for st, d, _, _ in changed(kb, rec["revision_id"]) if st == "queued"]
    assert last == {"objects": [{"object": v3.ref, "from": [1, 2], "to": v4.n}]}


def test_ingest_between_resolve_and_write_gives_one_item(kb, store, docs, monkeypatch):
    """Гонка: пакет разобрал путь в v1 и ещё не начал транзакцию записи, другой процесс принял v2. Ревизии
    ingest не видел — пункт ставит сам пакет (разд. 7.5, шаг 6), ровно один."""
    write(docs, V1)
    original = level4.check

    def racing(conn, batch, report, **kw):
        with db.connect(_dsn(kb)) as other:
            new_version(other, store, docs, V2)
        return original(conn, batch, report, **kw)

    monkeypatch.setattr(level4, "check", racing)
    result = send(kb, store, docs, note_atom())
    rec = result.records[0]
    assert kb.execute("SELECT object_version FROM source WHERE atom_revision_id = %s",
                      (rec["revision_id"],)).fetchone()[0] == 1
    items = changed(kb, rec["revision_id"])
    assert len(items) == 1 and items[0][2] == result.changeset_id
    assert [q["reason"] for q in result.queued].count("source_changed") == 1


def _dsn(conn, **extra) -> str:
    params = conninfo_to_dict(conn.info.dsn)
    params["password"] = conn.info.password
    return make_conninfo(**{**params, **extra})


def test_first_version_and_files_without_references_queue_nothing(kb, store, docs):
    write(docs, V1)
    objects.ingest(kb, store, docs, NOTE, agent=PERSON)
    new_version(kb, store, docs, V2)
    assert kb.execute("SELECT count(*) FROM review_item").fetchone()[0] == 0


def test_ingest_during_write_waits_and_does_not_duplicate(kb, store, docs, monkeypatch):
    """Новая версия во время транзакции записи пакета: ingest ждёт разделяемую блокировку объектов (разд. 7.5,
    шаг 2) и после фиксации пакета видит его ревизию — но пункт уже поставил пакет, второго нет."""
    write(docs, V1)
    app = f"amemo-ingest-{time.monotonic_ns()}"
    errors: list[BaseException] = []
    original = check._verdicts
    started: list[threading.Thread] = []

    def ingest_v2() -> None:
        try:
            with db.connect(_dsn(kb, application_name=app)) as other:
                new_version(other, store, docs, V2)
        except BaseException as e:                         # noqa: BLE001 — ошибку потока проверяет тест
            errors.append(e)

    def verdicts(conn, *args, **kw):
        if not started:                                    # ревизия уже записана, транзакция пакета открыта
            t = threading.Thread(target=ingest_v2)
            t.start()
            started.append(t)
            deadline = time.monotonic() + 30
            with db.connect(_dsn(kb)) as watch:            # своё соединение: в транзакции pg_stat_activity — снимок
                while watch.execute("SELECT count(*) FROM pg_stat_activity WHERE application_name = %s "
                                    "AND wait_event_type = 'Lock'", (app,)).fetchone()[0] < 1:
                    assert time.monotonic() < deadline, "ingest не встал в ожидание блокировки объектов"
                    time.sleep(0.02)
        return original(conn, *args, **kw)

    monkeypatch.setattr(check, "_verdicts", verdicts)
    result = send(kb, store, docs, note_atom())
    started[0].join(timeout=60)
    assert errors == []
    rec = result.records[0]
    # пакет записал ссылку на v1, когда v2 ещё не было: пункт — от новой версии, один
    items = changed(kb, rec["revision_id"])
    assert len(items) == 1 and items[0][2] is None
    assert [o["to"] for o in items[0][1]["objects"]] == [2]


def pending_with_source_changed(kb, store, docs):
    """Проверенный атом, ждущая правка на v1, новая версия v2: у правки пункты edit и source_changed."""
    write(docs, V1)
    first = send(kb, store, docs, note_atom()).records[0]
    records.set_status(kb, "atom", first["record_id"], "verified", agent=PERSON)
    result = send(kb, store, docs, note_atom(summary_plain={"ru": "Кронштейн держится на анкере."}),
                  first["record_id"])
    edit = result.records[0]
    new_version(kb, store, docs, V2)
    [sc] = [i for i in review.items(kb, reason="source_changed") if i["revision_id"] == edit["revision_id"]]
    [edit_item] = [q["id"] for q in result.queued if q["reason"] == "edit"]
    return first, edit, sc["id"], edit_item


def item_state(kb, item_id) -> str:
    return kb.execute("SELECT state FROM review_item WHERE id = %s", (item_id,)).fetchone()[0]


def test_confirmed_source_changed_on_pending_edit_is_only_a_verdict(kb, store, docs):
    """О правке решает её пункт edit: подтверждение по другой причине не меняет статус и не закрывает edit."""
    first, edit, sc, edit_item = pending_with_source_changed(kb, store, docs)
    out = review.resolve(kb, sc, "confirmed", agent=PERSON)
    assert out["status"] == "verified" and out["queued"] == []
    assert item_state(kb, sc) == "done" and item_state(kb, edit_item) == "queued"
    assert kb.execute("SELECT review_state FROM atom_revision WHERE id = %s",
                      (edit["revision_id"],)).fetchone()[0] == "pending"
    assert kb.execute("SELECT count(*) FROM status_log WHERE record_id = %s AND reason LIKE 'review:%%'",
                      (first["record_id"],)).fetchone()[0] == 0


def test_refuted_source_changed_on_pending_edit_declines_the_edit(kb, store, docs):
    """Опровержение отклоняет саму правку: статус записи прежний, текущая — прежняя, пункт edit устарел."""
    first, edit, sc, edit_item = pending_with_source_changed(kb, store, docs)
    out = review.resolve(kb, sc, "refuted", agent=PERSON)
    assert out["status"] == "verified"
    assert kb.execute("SELECT review_state FROM atom_revision WHERE id = %s",
                      (edit["revision_id"],)).fetchone()[0] == "declined"
    assert kb.execute("SELECT id FROM atom_current WHERE atom_id = %s",
                      (first["record_id"],)).fetchone()[0] == first["revision_id"]
    assert item_state(kb, sc) == "done" and item_state(kb, edit_item) == "obsolete"
    # пункт source_changed текущей ревизии — отдельный вопрос, он остаётся
    assert [st for st, *_ in changed(kb, first["revision_id"])] == ["queued"]


def test_replacement_pdf_keeps_exact_edition_and_flags_an_ambiguous_candidate(kb, store, docs):
    import pymupdf
    from amemo import documents
    from amemo.catalyst import scope

    name, quote = "perception-editions.pdf", "The observer identified a familiar image."
    path = docs / name
    def edition(lines):
        with pymupdf.open() as pdf:
            page = pdf.new_page()
            for index, line in enumerate(lines):
                page.insert_text((72, 72 + 20 * index), line)
            return pdf.tobytes()
    path.write_bytes(edition([quote, "A second sentence provides context for the first observation."]))
    old = objects.ingest(kb, store, docs, name, agent=PERSON)
    pin = {"object": old.ref, "object_version": 1, "digest": old.digest, "quote": quote,
           "prefix": "", "suffix": "", "selectors": [{"type":"page","value":"1"}]}
    rec = records.commit(kb,[records.Item("atom", {"kind":"note","label":{"en":"Observer"}, "body":{"en":quote},
                                                  "sources":[pin]})],agent=PERSON).revisions[0]
    with scope.operation(kb, PERSON):
        data = edition([quote,quote])
        token = documents.attach(kb, PERSON, old.object_id, data)["attachment"]
        documents.replace(kb, store, PERSON, old.object_id, 1, token)
        assert documents.candidates(kb, store, PERSON, old.object_id, rec.revision_id) == {"version":2,"items":[None]}
    assert objects.text(kb, store, old.object_id, 1)[0].count(quote) == 1
    assert objects.text(kb, store, old.object_id, 2)[0].count(quote) == 2
    assert changed(kb, rec.revision_id)[0][1] == {"objects":[{"object":old.ref,"from":[1],"to":2}]}
