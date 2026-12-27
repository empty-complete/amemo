"""«Найти», второй шаг (литература 6.5): другой файл той же работы по DOI — П6.24, половина по DOI. Издатели штампуют
каждую скачанную копию, поэтому отпечатки двух коллег не сходятся. Тесты идут только в CI."""
import json
import shutil
import uuid

import pymupdf
import pytest

from amemo import check, moved, objects, places
from amemo.check import Proposal
from amemo.ids import uuid7
from test_service_write import PERSON, V1

pytest_plugins = ["test_service_write"]

DOI = "10.1234/wind.2024.17"


def copy_of(path, *lines):
    """A PDF whose first page has these lines, as a publisher prints the DOI and the stamp of the download."""
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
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
