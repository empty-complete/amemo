"""«Найти», второй шаг (литература 6.5): другой файл той же работы по DOI и по цитатам записей — П6.24. Издатели
штампуют каждую скачанную копию, поэтому отпечатки двух коллег не сходятся. Тесты с базой идут только в CI."""
import json
import shutil
import uuid
from types import SimpleNamespace

import pymupdf
import pytest

from amemo import check, moved, objects, places, same_quotes, sources
from amemo.check import Proposal
from amemo.ids import uuid7
from test_service_write import PERSON, V1

pytest_plugins = ["test_service_write"]

DOI = "10.1234/wind.2024.17"


def copy_of(path, *lines):
    """A PDF whose first page has these lines, as a publisher prints the DOI and the stamp of the download."""
    return pages_of(path, lines)


def pages_of(path, *pages):
    """A PDF with these pages, each a list of lines."""
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    for lines in pages:
        page = doc.new_page()
        for i, line in enumerate(lines):
            page.insert_text((72, 72 + 24 * i), line)
    doc.save(path)
    doc.close()
    return path


def test_p6_24_a_stamped_copy_is_offered_by_the_doi_of_the_card_and_joins_it(start, kb, store, docs, tmp_path,
                                                                            monkeypatch):
    monkeypatch.setattr(places, "TEMP_ROOTS", ())            # the folder of the tests itself is a temporary one
    client = start(person=True)
    mine = copy_of(tmp_path / "old" / "wind.pdf", "Wind load on the facade", "Downloaded by Ann")
    added = client.post(f"{V1}/documents/add", json={"paths": [str(mine)]}).json()["added"][0]
    card = added["card"]
    mine.unlink()
    far = tmp_path / "far"
    copy_of(far / "downloads" / "s-0017.pdf", "Wind load on the facade", f"https://doi.org/{DOI}", "Downloaded by Bob")
    copy_of(far / "snow.pdf", "Snow load on the roof", "https://doi.org/10.1234/snow.2020.1")
    find, apply = f"{V1}/documents/find", f"{V1}/documents/find/apply"
    body = {"paths": [str(far)], "object": added["id"]}
    got = client.post(find, json=body)                       # the card has no DOI yet: nothing to compare
    assert got.status_code == 200 and "other" not in got.json(), got.text

    n, payload = kb.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()
    payload = {k: v for k, v in payload.items() if k != "bib_by"} | {"bib": {**payload["bib"], "DOI": DOI}}
    result = check.submit(kb, store, docs, [Proposal("atom", payload, uuid.UUID(card), base_revision=n)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    got = client.post(find, json=body).json()
    assert (got["found"], got["total"]) == (0, 1)
    from amemo.service import http_held
    with monkeypatch.context() as m:                         # more files than one press offers: the rest is not hidden
        m.setattr(http_held, "OFFERS", 0)
        many = client.post(find, json=body).json()
    assert got["cut"] is False and many["cut"] is True and "other" not in many
    [offer] = got["other"]
    assert (offer["name"], offer["card"]) == ("s-0017.pdf", card)
    assert str(tmp_path) not in json.dumps(got)              # the answer names no path
    assert "other" not in client.post(find, json={"paths": [str(far)]}).json()     # «Указать папку» has no second step

    ids = {"ids": [offer["id"]]}
    refused = client.post(apply, json=ids, headers={"X-Amemo-Agent": "model:helper"})
    assert refused.status_code == 403 and refused.json()["code"] == "person_required"
    assert client.post(apply, json={**ids, "paths": [str(far)]}).status_code == 422
    unknown = client.post(apply, json={"ids": [offer["id"], str(uuid7())]})
    assert unknown.status_code == 409 and unknown.json()["code"] == "ticket_unavailable"
    accepted = client.post(apply, json=ids)
    assert accepted.status_code == 200 and accepted.json() == {"added": 1}, accepted.text
    files = client.get(f"{V1}/documents/{card}").json()["files"]
    assert {f["name"]: f["state"] for f in files} == {"wind.pdf": "not_found", "s-0017.pdf": "in_place"}
    assert "other" not in client.post(find, json=body).json()        # the card holds this file now


def test_find_takes_the_file_of_a_cloud_record_on_whose_page_it_was_pressed(pg, store, tmp_path):
    file = copy_of(tmp_path / "work" / "a.pdf", "Wind load on the facade")
    v = objects.add_file(pg, store, file, agent="person:ann").version
    with pytest.raises(moved.MovedError) as e:               # the file changed after it was offered
        moved.accept_work(pg, store, file, "sha256:" + "0" * 64, str(uuid7()), agent="person:ann")
    assert e.value.code == "other_file"
    # as it comes from a cloud crystal: the version is known, the file never lay here
    remote = uuid7()
    pg.execute("INSERT INTO remote (id, name, url, token) VALUES (%s, 'team', 'https://team.example', 'amt_x')",
               (remote,))
    pg.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'pulled')", (v.object_id, remote))
    pg.execute("DELETE FROM object_place WHERE object_id = %s", (v.object_id,))
    (tmp_path / "far").mkdir()
    shutil.move(file, tmp_path / "far" / "b.pdf")
    assert moved.find_folder(pg, store, tmp_path / "far", agent="person:ann") == (0, 0)
    assert moved.find_folder(pg, store, tmp_path / "far", agent="person:ann", also=v.object_id) == (1, 1)
    assert objects.file_state(pg, store, v.object_id, v.n) == "in_place"


WIND = "The wind load on the facade grows with the height of the building"
ICE = "Ice on the sensor raises the reading of humidity"


def _need(*quotes):
    return same_quotes.needed([same_quotes.Quote(uuid7(), 1, sources.normalize(text)[0], page)
                               for text, page in quotes])


def test_a_file_fits_a_card_only_with_every_quote_word_for_word(tmp_path):
    """The quotes stand on their pages or a cover page away; nothing is looked for in a fuzzy way."""
    need = _need((WIND, 1), (ICE, 2))
    same = pages_of(tmp_path / "same.pdf", [WIND], [ICE])
    shifted = pages_of(tmp_path / "cover.pdf", ["Downloaded by Bob"], [WIND], [ICE])
    far = pages_of(tmp_path / "far.pdf", *([["Page"]] * 5), [WIND], [ICE])
    less = pages_of(tmp_path / "less.pdf", [WIND], [ICE.replace("humidity", "humidities of")])
    empty = pages_of(tmp_path / "scan.pdf", [], [])
    broken = tmp_path / "broken.pdf"
    broken.write_bytes(b"%PDF-1.4 cut")
    assert [f.name for f in (same, shifted, far, less, empty, broken)
            if same_quotes.fitting(f, [("card", need)])] == ["same.pdf", "cover.pdf"]
    # a quote without a page: a small file is searched whole, a large one proves nothing
    anywhere = _need((WIND, None))
    assert same_quotes.fitting(far, [("card", anywhere)]) == ["card"]
    large = pages_of(tmp_path / "large.pdf", [WIND], *([["Page"]] * same_quotes.SMALL))
    assert same_quotes.fitting(large, [("card", anywhere)]) == []
    # one short common phrase is not enough to offer anything; several quotes are enough together
    assert _need(("in accordance with", 1)) == []
    assert len(_need(("in accordance with", 1), ("the results of the test", 2))) == 2


def test_the_doi_is_found_first_and_the_quotes_take_only_the_time_left(tmp_path, monkeypatch):
    """A big folder must not lose the file a19 found by its DOI: the quotes are read after it."""
    pages_of(tmp_path / "a.pdf", [WIND, ICE])
    pages_of(tmp_path / "z.pdf", ["Wind load on the facade", f"https://doi.org/{DOI}"])
    first = uuid7()
    monkeypatch.setattr(moved, "_works", lambda conn, files, one: {DOI: [("doi-card", set(), [])]})
    monkeypatch.setattr(moved, "_quoted", lambda conn, files, one, offered: [
        [(("quoted-card", set(), [first]), _need((WIND, 1)))], [(("later-card", set(), [first]), _need((ICE, 1)))]])

    def offered(cut):
        got = moved.same_work(None, tmp_path, [first], first=first, cut=cut)
        return [(o["card"], o["file"].name) for o in got]
    whole: list = []
    assert offered(whole) == [("doi-card", "z.pdf"), ("quoted-card", "a.pdf"), ("later-card", "a.pdf")]
    assert whole == []
    clock = [0.0]
    look = same_quotes.fitting

    def slow(file, waiting, *, until=None):
        clock[0] += moved.WORK_SECONDS + 1
        return look(file, waiting)
    monkeypatch.setattr(same_quotes, "fitting", slow)
    monkeypatch.setattr(moved, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    late: list = []
    assert offered(late) == [("doi-card", "z.pdf"), ("quoted-card", "a.pdf")] and late == [True]


def test_p6_24_a_file_with_all_quotes_is_offered_and_joins_the_card(start, kb, store, docs, tmp_path, monkeypatch):
    """The other half of П6.24: a card without a DOI. The file with every quote is offered, one with a quote missing
    is not; «Принять» counts the quotes and changes neither a verdict nor an open item."""
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    client = start(person=True)
    mine = pages_of(tmp_path / "old" / "report.pdf", ["Report on the facade", WIND], [ICE])
    added = client.post(f"{V1}/documents/add", json={"paths": [str(mine)]}).json()["added"][0]
    card = added["card"]
    src = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()[0]["sources"][0]
    own = {k: src[k] for k in ("object", "object_version", "digest")}
    quoted = [{"ref": f"@n{page}", "kind": "note", "label": {"ru": f"Заметка {page}"},
               "summary_plain": {"ru": f"Отчёт, страница {page}."},
               "sources": [{**own, "selectors": [{"type": "page", "value": str(page)}], "quote": text}]}
              for text, page in ((WIND, 1), (ICE, 2))]
    result = check.submit(kb, store, docs, [Proposal("atom", q) for q in quoted], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    mine.unlink()
    far = tmp_path / "far"
    pages_of(far / "less.pdf", ["Notes of another day", WIND], ["Another table with the readings of a warm week"])
    pages_of(far / "s-0018.pdf", ["Downloaded by Bob"], ["Report on the facade", WIND], [ICE])
    find, body = f"{V1}/documents/find", {"paths": [str(far)], "object": added["id"]}
    got = client.post(find, json=body).json()
    [offer] = got["other"]
    assert (offer["name"], offer["card"], got["cut"]) == ("s-0018.pdf", card, False)
    around = f"{V1}/objects/{added['id']}/around"
    where = {"version": 1, "page": 2, "quote": ICE}
    assert "other" not in client.get(around, params=where).json()          # nothing is written before «Принять»
    marks = "SELECT verdict, page, checked_at FROM source WHERE quote IS NOT NULL ORDER BY id"
    items = "SELECT id, state FROM review_item ORDER BY id"
    before = kb.execute(marks).fetchall(), kb.execute(items).fetchall()
    accepted = client.post(f"{find}/apply", json={"ids": [offer["id"]]})
    assert accepted.json() == {"added": 1, "quotes": {"found": 2, "total": 2}}, accepted.text
    assert (kb.execute(marks).fetchall(), kb.execute(items).fetchall()) == before
    # the source of the lost file is shown its page in the other file
    other = client.get(around, params=where).json()["other"]
    assert (other["name"], other["page"], other["version"]) == ("s-0018.pdf", 3, 1)
    # one more file, without a quote: the answer says so, once for every quote
    less = client.post(f"{V1}/documents/add", json={"paths": [str(far / "less.pdf")]}).json()["added"][0]
    joined = client.post(f"{V1}/documents/{card}/files", json={"object": less["id"]})
    assert joined.json() == {"added": True, "quotes": {"found": 1, "total": 2}}, joined.text


def test_an_accepted_file_stands_for_the_lost_file_whose_quotes_it_has(start, kb, store, docs, tmp_path, monkeypatch):
    """A card with two lost files: «Это он» ended the search for the first of them, whichever was offered, for good."""
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    client = start(person=True)
    old, away, far = tmp_path / "old", tmp_path / "away", tmp_path / "far"
    extra = pages_of(old / "tables.pdf", ["Tables of another laboratory"])
    mine = pages_of(old / "report.pdf", ["Report on the facade", WIND], [ICE])
    added = client.post(f"{V1}/documents/add", json={"paths": [str(extra), str(mine)]}).json()["added"]
    card, (tables, report) = added[0]["card"], (uuid.UUID(one["id"]) for one in added)
    assert client.post(f"{V1}/documents/{card}/files", json={"object": str(report)}).json()["added"] is True
    digest = kb.execute("SELECT digest FROM object_version WHERE object_id = %s", (report,)).fetchone()[0]
    own = {"object": f"obj:{report}", "object_version": 1, "digest": digest}
    quoted = [{"ref": f"@n{page}", "kind": "note", "label": {"ru": f"Заметка {page}"},
               "summary_plain": {"ru": f"Отчёт, страница {page}."},
               "sources": [{**own, "selectors": [{"type": "page", "value": str(page)}], "quote": text}]}
              for text, page in ((WIND, 1), (ICE, 2))]
    result = check.submit(kb, store, docs, [Proposal("atom", q) for q in quoted], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    extra.unlink()
    away.mkdir()
    mine.rename(away / "report.pdf")
    pages_of(far / "s-0018.pdf", ["Downloaded by Bob"], ["Report on the facade", WIND], [ICE])

    def lost() -> set:
        left: list = []
        moved.find_folder(kb, store, old, agent=PERSON, left=left)
        return set(left)

    assert lost() == {tables, report}
    find = f"{V1}/documents/find"
    [offer] = client.post(find, json={"paths": [str(far)], "object": str(tables)}).json()["other"]
    assert offer["name"] == "s-0018.pdf"
    accepted = client.post(f"{find}/apply", json={"ids": [offer["id"]]})
    assert accepted.json() == {"added": 1, "quotes": {"found": 2, "total": 2}}, accepted.text
    assert lost() == {tables}
    # the lost file itself is found and lost once more: it is counted again
    assert moved.find_folder(kb, store, away, agent=PERSON, also=report) == (1, 2)
    (away / "report.pdf").unlink()
    assert lost() == {tables, report}
    # a DOI names the work, not the file: the pressed one or the only one, else it is not known
    n, payload = kb.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()
    payload = {k: v for k, v in payload.items() if k != "bib_by"} | {"bib": {**payload["bib"], "DOI": DOI}}
    result = check.submit(kb, store, docs, [Proposal("atom", payload, uuid.UUID(card), base_revision=n)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    assert [moved._works(kb, files, first)[DOI][0][2] for files, first in (
        ([tables, report], report), ([tables, report], None), ([tables], None))] == [[report], [], [tables]]


def test_a_folder_too_large_for_the_search_says_so(pg, store, tmp_path, monkeypatch):
    file = copy_of(tmp_path / "work" / "a.pdf", "Wind load on the facade")
    objects.add_file(pg, store, file, agent="person:ann")
    file.unlink()
    for k in range(3):
        copy_of(tmp_path / "far" / f"{k}.pdf", f"Page {k}")
    copy_of(tmp_path / "far" / "deeper" / "3.pdf", "Page 3")
    cut: list = []
    assert moved.find_folder(pg, store, tmp_path / "far", agent="person:ann", cut=cut) == (0, 1) and cut == []
    monkeypatch.setattr(moved, "FOLDER_MAX", 2)
    assert moved.find_folder(pg, store, tmp_path / "far", agent="person:ann", cut=cut) == (0, 1) and cut == [True]
