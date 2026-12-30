"""The marks at a record over HTTP (amemo/service/http_notes.py): the person asks to look again and answers a question,
a program sees neither."""
import pytest

from amemo.catalyst import requests_write
from requests_support import OWNER, links, make, write

V1 = "/api/v1"


@pytest.fixture
def client(serve, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    client = serve(page=True)
    assert client.get(f"{V1}/session").status_code == 200
    return client


def test_the_wish_and_the_answer(client, pg, store):
    note, other = write(pg, store, "Тимур прислал смету."), write(pg, store, "Смета принята.")
    mark = requests_write.mark(pg, note, "who", by="catalyst", word="Тимур", name="Тимур", key="тимур")
    page = f"{V1}/records/atm:{note}"

    rows = client.get(f"{V1}/records").json()["items"]
    assert {row["ref"]: row.get("asks", False) for row in rows} == {f"atm:{note}": True, f"atm:{other}": False}
    hits = client.get(f"{V1}/search", params={"q": "Тимур"}).json()["items"]
    assert [row["ref"] for row in hits if row.get("asks")] == [f"atm:{note}"]
    [asked] = client.get(page).json()["marks"]
    assert asked == {"id": str(mark), "kind": "who", "state": "open", "word": "Тимур", "name": "Тимур", "options": []}

    made = client.post(f"{page}/marks", json={"kind": "again"})
    assert made.status_code == 201
    assert client.post(f"{page}/marks", json={"kind": "again"}).json() == made.json()             # the same one
    assert [m["kind"] for m in client.get(page).json()["marks"]] == ["who", "again"]
    assert client.delete(f"{page}/marks/{made.json()['id']}").status_code == 204

    done = client.post(f"{V1}/marks/{mark}/answer", json={"answer": "new", "name": "Тимур Ким"})
    assert done.status_code == 200 and done.json()["records"] == 1
    shown = client.get(page).json()
    assert [one["label"] for one in shown["about"]] == ["Тимур Ким"] and "marks" not in shown
    late = client.post(f"{V1}/marks/{mark}/answer", json={"answer": "not_person"})
    assert (late.status_code, late.json()["code"]) == (409, "mark_closed")
    assert client.post(f"{V1}/changesets/{done.json()['changeset']}/revert", json={}).status_code == 200
    assert client.get(page).json()["marks"] == [asked]


def test_a_program_sees_no_question_and_answers_none(client, serve, pg, store):
    note = write(pg, store, "Тимур прислал смету.")
    mark = requests_write.mark(pg, note, "who", by="catalyst", word="Тимур", name="Тимур", key="тимур")
    program = serve()
    page = f"{V1}/records/atm:{note}"
    shown = program.get(page)
    assert shown.status_code == 200 and "marks" not in shown.json()
    assert all("asks" not in row for row in program.get(f"{V1}/records").json()["items"])
    hits = program.get(f"{V1}/search", params={"q": "Тимур"}).json()["items"]
    assert hits and all("asks" not in hit for hit in hits)
    for path, body in ((f"{page}/marks", {"kind": "again"}), (f"{V1}/marks/{mark}/answer", {"answer": "new"}),
                       (f"{page}/person", {"person": f"atm:{note}"})):
        refused = program.post(path, json=body)
        assert (refused.status_code, refused.json()["code"]) == (403, "person_required")


def test_the_page_names_the_wrong_person_for_another(client, pg, store):
    """Only somebody Catalyst had put there can be taken for somebody else here; the rest is the form of the record."""
    note, anna = write(pg, store, "Звонила Анна."), make(pg, "person", "Анна Белова")
    refused = client.post(f"{V1}/records/atm:{note}/person", json={"person": f"atm:{anna}"})
    assert refused.status_code == 404
    aim = make(pg, "note", "Смета")
    mark = requests_write.mark(pg, note, "link", by="catalyst", word="Звонила", name="смету", key="смету")
    done = client.post(f"{V1}/marks/{mark}/answer", json={"answer": "bound", "to": f"atm:{aim}"})
    assert done.status_code == 200 and links(pg, note) == {aim}
    assert client.post(f"{V1}/marks/{mark}/answer", json={"answer": "bound", "to": 5}).status_code == 400
    assert pg.execute("SELECT agent FROM changeset WHERE id = %s", (done.json()["changeset"],)).fetchone() == (OWNER,)
