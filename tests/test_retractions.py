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
