"""«Отозванные» (литература, lit-28): П5.26. Список Retraction Watch — три строки, сделанные руками
(tests/fixtures/lookup/retraction_watch.csv); копии настоящего списка в репозитории нет."""
from pathlib import Path

import pytest

from amemo import check
from amemo.check import Proposal
from amemo.cite import lookup
from amemo.cite.lookup import retractions, work
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]
CSV = (Path(__file__).parent / "fixtures" / "lookup" / "retraction_watch.csv").read_bytes()


def test_the_list_counts_retractions_only_and_a_later_reinstatement_takes_one_back():
    rows = retractions.index(CSV.decode())
    assert rows == {"10.5555/retracted-1": {"notice": "10.5555/notice-1", "date": "2021-03-05"}}


def test_a_cut_download_or_a_page_that_is_not_the_list_is_refused_and_not_counted_as_none(monkeypatch):
    # text-lookup-1: both answered «Отозвано: 0» and replaced the good copy
    class Cut:
        status = 200
        headers = {"Content-Length": str(len(CSV))}

        sent = False

        def read1(self, amount):
            if self.sent:
                return b""
            self.sent = True
            return CSV[: len(CSV) // 2]

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    monkeypatch.setattr(lookup.OPENER, "open", lambda request, timeout: Cut())
    with pytest.raises(retractions.Unavailable) as cut:
        retractions.download()
    assert cut.value.state == "offline"
    with pytest.raises(retractions.Unavailable) as page:
        retractions.download(lambda url, headers: (200, b"<!DOCTYPE html><title>Sign in</title>"))
    assert page.value.state == "busy"


def test_p5_26_a_retracted_work_is_marked_and_the_check_sends_no_doi(kb, store, docs, tmp_path):
    made = check.submit(kb, store, docs, [
        Proposal("atom", {"ref": "@a", "kind": "document", "label": {"ru": "a"},
                          "bib": {"type": "article-journal", "title": "One", "DOI": "10.5555/Retracted-1"}}),
        Proposal("atom", {"ref": "@b", "kind": "document", "label": {"ru": "b"},
                          "bib": {"type": "article-journal", "title": "Two", "DOI": "10.5555/corrected-2"}})],
        agent=PERSON)
    bad, good = (str(r["record_id"]) for r in made.records)
    calls = []

    def get(url, headers):
        calls.append((url, headers))
        return 200, CSV
    got = work.check_retractions(kb, store, tmp_path, agent=PERSON, get=get)
    assert calls == [(retractions.URL, {"Accept": "text/csv"})]
    assert got["retracted"] == [bad] and got["checked"] == 2 and got["source"] == retractions.SOURCE
    status = {str(a): p["bib"].get("status") for a, p in kb.execute(
        "SELECT atom_id, payload FROM atom_current WHERE atom_id = ANY(%s::uuid[])", ([bad, good],))}
    assert status == {bad: "retracted", good: None}
    assert retractions.load(tmp_path)[1] == retractions.index(CSV.decode())
    revised = CSV.replace(b"RETRACTED-1", b"OTHER-1")
    again = work.check_retractions(kb, store, tmp_path, agent=PERSON, get=lambda *_: (200, revised))
    assert again["retracted"] == []
    card = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (bad,)).fetchone()[0]
    assert "status" not in card["bib"] and card["bib"]["title"] == "One"


NOTICE = (b'{"message": {"items": [{"DOI": "10.5555/notice-1", "update-to": [{"DOI": "10.5555/RETRACTED-1", '
          b'"type": "retraction"}, {"DOI": "10.5555/other", "type": "retraction"}]}, {"DOI": "10.5555/erratum", '
          b'"update-to": [{"DOI": "10.5555/corrected-2", "type": "correction"}]}]}}')


def test_the_fallback_asks_crossref_by_updates_in_batches_and_counts_only_retractions():
    calls = []

    def get(url, headers):
        calls.append(url)
        return 200, NOTICE
    dois = [f"10.5555/x-{i}" for i in range(60)] + ["10.5555/retracted-1", "10.5555/corrected-2"]
    assert retractions.crossref_retracted(dois, get) == {"10.5555/retracted-1"}
    assert len(calls) == 2 and calls[0].startswith(retractions.CROSSREF + "/works?filter=updates%3A10.5555%2Fx-0")
    with pytest.raises(retractions.Unavailable) as busy:
        retractions.crossref_retracted(["10.5555/a"], lambda url, headers: (429, b""))
    assert busy.value.state == "busy"


def test_without_the_list_the_refusal_counts_the_dois_and_via_crossref_marks_them(kb, store, docs, tmp_path):
    made = check.submit(kb, store, docs, [
        Proposal("atom", {"ref": "@a", "kind": "document", "label": {"ru": "a"},
                          "bib": {"type": "article-journal", "title": "One", "DOI": "10.5555/Retracted-1"}}),
        Proposal("atom", {"ref": "@b", "kind": "document", "label": {"ru": "b"},
                          "bib": {"type": "article-journal", "title": "Two", "DOI": "10.5555/corrected-2"}})],
        agent=PERSON)
    bad = str(made.records[0]["record_id"])
    with pytest.raises(work.Refusal) as no_list:
        work.check_retractions(kb, store, tmp_path, agent=PERSON, get=lambda url, headers: (503, b""))
    assert no_list.value.code == "lookup_busy" and no_list.value.extra == {"dois": 2}
    sent = []

    def crossref(url, headers):
        sent.append(url)
        return 200, NOTICE
    got = work.check_retractions(kb, store, tmp_path, agent=PERSON, get=crossref, via="crossref",
                                 pacer=lookup.Pacer(sleep=lambda s: None))
    assert len(sent) == 1 and got["retracted"] == [bad] and got["source"] == retractions.CROSSREF
    # Even a list that also reports the DOI does not own the earlier Crossref mark.
    work.check_retractions(kb, store, tmp_path, agent=PERSON, get=lambda *_: (200, CSV))
    revised = CSV.replace(b"RETRACTED-1", b"OTHER-1")
    again = work.check_retractions(kb, store, tmp_path, agent=PERSON, get=lambda *_: (200, revised))
    assert again["retracted"] == [bad] and again["written"] == 0
    card = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (bad,)).fetchone()[0]
    assert card["bib"]["status"] == "retracted"
