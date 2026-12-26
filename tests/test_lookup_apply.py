"""«В сети» в базе (литература, lit-28): П2.3 (без нажатия запросов нет), П5.3 (поле человека сеть не меняет),
П5.27 (записанные запросы набора совпадают со строками). Сети нет: work.GET — записанные ответы."""
from pathlib import Path

import pytest

from amemo import card_proposals, check, doc_jobs
from amemo.check import Proposal
from amemo.cite import lookup
from amemo.cite.lookup import work
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]
FIX = Path(__file__).parent / "fixtures" / "lookup"


def cards_(kb, store, docs, *bibs) -> list[str]:
    made = check.submit(kb, store, docs, [Proposal("atom", {"ref": f"@c{i}", "kind": "document",
                                                            "label": {"ru": "x"}, "bib": bib})
                                          for i, bib in enumerate(bibs)], agent=PERSON)
    assert made.state == "approved", made.report["issues"]
    return [str(r["record_id"]) for r in made.records]


@pytest.fixture
def net(monkeypatch):
    calls = []

    def get(url, headers):
        calls.append(url)
        if url.startswith("https://doi.org/"):
            return 200, (FIX / "doi_200.json").read_bytes()
        if url.startswith("https://openlibrary.org/"):
            return 200, (FIX / "openlibrary_200.json").read_bytes()
        return 200, (FIX / "crossref_search.json").read_bytes()
    monkeypatch.setattr(work, "GET", get)
    monkeypatch.setattr(lookup, "PACER", _Still())
    return calls


class _Still:
    def wait(self, to):
        pass


def test_p2_3_no_request_without_the_press(kb, store, docs, net):
    ids = cards_(kb, store, docs, {"type": "article-journal", "DOI": "10.1038/nature14539"},
                 {"type": "book", "ISBN": "9780262035613"})
    assert work.plan(kb, ids)["recipients"] == [{"to": "doi", "count": 1}, {"to": "isbn", "count": 1}]
    job = work.start(kb, ids, by=PERSON)["job"]
    assert net == [] and job["state"] == "running"
    doc_jobs.stop(kb, job["id"])


def test_p5_3_an_answer_of_the_net_does_not_change_a_field_of_a_person(kb, store, docs, net):
    [atom_id] = cards_(kb, store, docs, {"type": "article-journal", "title": "Глубокое обучение (рус. пер.)",
                                         "DOI": "10.1038/nature14539", "language": "en"})
    got = work.one(kb, atom_id, by=PERSON)
    applied = work.apply(kb, store, got["job"]["id"], [{"card": atom_id, "candidate": 0}], agent=PERSON)
    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()[0]
    assert body["bib"]["title"] == "Глубокое обучение (рус. пер.)" and body["bib_by"]["title"] == PERSON
    assert body["bib"]["container-title"] == "Nature" and body["bib_by"]["container-title"] == "service"
    assert applied["written"] == 1 and applied["proposals"] == 1
    [offer] = card_proposals.open_(kb, atom_id)["items"]
    assert offer["origin"] == "service" and [f["name"] for f in offer["fields"]] == ["title"]


def test_p5_27_the_requests_of_a_set_match_the_lines(kb, store, docs, net):
    bibs = [{"type": "article-journal", "DOI": f"10.1038/nature{i}"} for i in range(40)] + \
        [{"type": "book", "ISBN": isbn} for isbn in ("9780262035613", "9780262033848")] + \
        [{"type": "document", "title": "Deep learning"}]     # две книги разные: один ISBN — одна карточка (5.8)
    ids = cards_(kb, store, docs, *bibs)
    lines = work.plan(kb, ids)["recipients"]
    job = work.start(kb, ids, by=PERSON)["job"]
    params = kb.execute("SELECT params FROM doc_job WHERE id = %s", (job["id"],)).fetchone()[0]
    cursor = None
    while True:
        cursor, ok = work.step(kb, None, params, cursor)
        if ok is None:
            break
    hosts = {"doi": "https://doi.org/", "isbn": "https://openlibrary.org/", "title": "https://api.crossref.org/"}
    assert lines == [{"to": "doi", "count": 40}, {"to": "isbn", "count": 2}, {"to": "title", "count": 1}]
    assert [sum(u.startswith(hosts[line["to"]]) for u in net) for line in lines] == [40, 2, 1] and len(net) == 43


def _answered_set(kb, store, docs, first=0):
    """Three cards and a finished look up of them, as the runner leaves it."""
    import uuid
    from datetime import datetime, timezone
    from psycopg.types.json import Jsonb
    from amemo.ids import uuid7
    ids = cards_(kb, store, docs, *[{"type": "article-journal", "DOI": f"10.1038/nature{first + i}"}
                                    for i in range(3)])
    found = []
    for i in ids:
        payload = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (i,)).fetchone()[0]
        found.append(work._one(kb, uuid.UUID(i), payload))
    assert all(r["state"] == "found" for r in found)
    job, now = uuid7(), datetime.now(timezone.utc)
    kb.execute("INSERT INTO doc_job (id, kind, state, total, done, failed, cursor, params, by, started_at, "
               "finished_at) VALUES (%s, %s, 'done', 3, 3, 0, %s, %s, %s, %s, %s)",
               (job, work.KIND, Jsonb({"i": 3, "results": found}), Jsonb({"cards": ids}), PERSON, now, now))
    return ids, job


def test_documents_pages_3_a_finished_set_leaves_the_bar_only_by_accept_or_put_away(kb, store, docs, net):
    ids, job = _answered_set(kb, store, docs)
    assert [j["id"] for j in doc_jobs.view(kb)] == [str(job)]                 # its answers wait in the bar
    work.apply(kb, store, job, [{"card": i, "candidate": 0} for i in ids], agent=PERSON)
    assert doc_jobs.view(kb) == []
    _, other = _answered_set(kb, store, docs, first=10)
    work.close(kb, other)
    assert doc_jobs.view(kb) == [] and work.results(kb, other)["results"]    # «Убрать»: the answers stay


def test_a_finished_set_stays_in_the_bar_after_later_jobs(kb, store, docs, net):
    """documents-lookup-1: five later single look ups or other finished jobs pushed the set out of the bar of five."""
    from datetime import datetime, timedelta, timezone
    from amemo import copies
    from amemo.ids import uuid7
    ids, job = _answered_set(kb, store, docs)
    for i in range(6):
        work.one(kb, ids[i % 3], by=PERSON)
        later = datetime.now(timezone.utc) + timedelta(seconds=i + 1)
        kb.execute("INSERT INTO doc_job (id, kind, state, total, done, failed, params, by, started_at, finished_at) "
                   "VALUES (%s, %s, 'done', 1, 1, 0, '{}', %s, %s, %s)", (uuid7(), copies.JOB, PERSON, later, later))
    shown = doc_jobs.view(kb)
    assert shown[0]["id"] == str(job) and all(j["kind"] != work.KIND for j in shown[1:])


def test_accept_on_a_stopped_set_keeps_it_to_go_on(kb, store, docs, net):
    """documents-lookup-2: «Принять» on a set stopped after 2 of 3 cards put the whole job away with «Продолжить»."""
    ids, job = _answered_set(kb, store, docs)
    kb.execute("UPDATE doc_job SET state = 'stopped', done = 2, finished_at = NULL, stopped_at = now(), "
               "cursor = jsonb_set(cursor, '{i}', '2') WHERE id = %s", (job,))
    work.apply(kb, store, job, [{"card": ids[0], "candidate": 0}], agent=PERSON)
    assert [j["id"] for j in doc_jobs.view(kb)] == [str(job)]


def test_a_set_with_a_card_that_is_gone_is_written_for_the_other_cards(kb, store, docs, net):
    """documents-pages-7: «Принять» stopped at the first card that was gone (404 for all), every press again."""
    ids, job = _answered_set(kb, store, docs)
    kb.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (ids[1],))      # removed before «Принять»
    applied = work.apply(kb, store, job, [{"card": i, "candidate": 0} for i in ids], agent=PERSON)
    assert applied["refused"] == [ids[1]] and applied["skipped"] == 1
    assert set(applied["cards"]) == {ids[0], ids[2]}
    titles = [kb.execute("SELECT payload->'bib'->>'title' FROM atom_current WHERE atom_id = %s", (i,)).fetchone()[0]
              for i in ids]
    assert titles == ["Deep learning", None, "Deep learning"]
    with pytest.raises(work.Refusal):                       # «Верно» on the one card that is gone still says so
        work.apply(kb, store, job, [{"card": ids[1], "candidate": 0}], agent=PERSON)


def test_matches_unticked_at_accept_on_a_stopped_set_are_not_ticked_again_after_go_on(kb, store, docs, net):
    """read-11 live-documents-3: a set stopped after 2 of 3 cards, «Принять» with one of the two; after «Продолжить»
    only the third card has a sure match, and the two earlier rows are still there."""
    from psycopg.types.json import Jsonb
    ids, job = _answered_set(kb, store, docs)
    cursor = kb.execute("SELECT cursor FROM doc_job WHERE id = %s", (job,)).fetchone()[0]
    for r in cursor["results"]:                        # each card has one sure match, as a first page gives it
        r["candidates"] = [{**c, "sure": i == 0} for i, c in enumerate(r["candidates"])]
    asked = {"i": 2, "results": cursor["results"][:2]}
    kb.execute("UPDATE doc_job SET state = 'stopped', done = 2, finished_at = NULL, stopped_at = now(), cursor = %s "
               "WHERE id = %s", (Jsonb(asked), job))
    work.apply(kb, store, job, [{"card": ids[0], "candidate": 0}], agent=PERSON)      # the second one unticked
    kb.execute("UPDATE doc_job SET cursor = %s WHERE id = %s", (Jsonb(cursor), job))   # «Продолжить» asked the third
    rows = work.results(kb, job)["results"]
    assert [r["card"] for r in rows] == ids
    assert [any(c["sure"] for c in r["candidates"]) for r in rows] == [False, False, True]
    assert rows[1]["candidates"] and rows[1]["candidates"][0]["csl"] == cursor["results"][1]["candidates"][0]["csl"]


def test_a_row_the_window_had_not_shown_is_not_dealt_with(kb, store, docs, net):
    """read-13 live-11: a step on its way at «Стоп» adds the third row after the window read two; «Принять» there
    leaves the third with its sure match."""
    from psycopg.types.json import Jsonb
    ids, job = _answered_set(kb, store, docs)
    cursor = kb.execute("SELECT cursor FROM doc_job WHERE id = %s", (job,)).fetchone()[0]
    for r in cursor["results"]:
        r["candidates"] = [{**c, "sure": i == 0} for i, c in enumerate(r["candidates"])]
    kb.execute("UPDATE doc_job SET state = 'stopped', finished_at = NULL, stopped_at = now(), cursor = %s "
               "WHERE id = %s", (Jsonb(cursor), job))
    work.apply(kb, store, job, [{"card": ids[0], "candidate": 0}], agent=PERSON, shown=2)
    rows = work.results(kb, job)["results"]
    assert [any(c["sure"] for c in r["candidates"]) for r in rows] == [False, False, True]
