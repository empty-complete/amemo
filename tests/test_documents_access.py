"""Кто добавляет документ по пути и кто читает файл, добавленный человеком (литература, lit-6; спецификация,
раздел 6.2): П6.3, П6.27, П6.36."""
import json

from amemo.service import http_add, http_care, http_find, http_held, tickets

PDF = (b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj "
       b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")
ADD = "/api/v1/documents/add"
# every address that takes a path or a ticket of the dialog; a new one fails here until it is checked below
CARE_FIND = "/api/v1/documents/care/find"
CHECKED = {("POST", ADD), ("POST", "/api/v1/documents/find"), ("POST", "/api/v1/objects/{id}/versions/{n}/place"),
           ("POST", CARE_FIND)}


def _client(serve, tmp_path, **env):
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state"), **env})
    return client


def _person(client):
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()


def test_p6_3_p6_36_a_path_comes_only_from_the_person_and_the_app_service_takes_only_a_ticket(
        serve, pg, tmp_path, monkeypatch):
    taking = {(m, r.path) for r in (*http_add.ROUTES, *http_held.ROUTES, *http_find.ROUTES, *http_care.ROUTES)
              for m in (r.methods or ()) if m == "POST" and r.path.endswith(("/add", "/find", "/place"))}
    assert taking == CHECKED
    file = tmp_path / "a.pdf"
    file.write_bytes(PDF)
    client = _client(serve, tmp_path)
    # a model (no cookie of the person), an agent header: 403 person_required
    got = client.post(ADD, json={"paths": [str(file)]})
    assert got.status_code == 403 and got.json()["code"] == "person_required"
    _person(client)
    got = client.post(ADD, json={"paths": [str(file)]}, headers={"X-Amemo-Agent": "model:helper"})
    assert got.status_code == 403 and got.json()["code"] == "person_required"
    got = client.post(CARE_FIND, json={"paths": [str(tmp_path)]}, headers={"X-Amemo-Agent": "model:helper"})
    assert got.status_code == 403 and got.json()["code"] == "person_required"
    # the service without the app takes the person's paths
    assert client.post(ADD, json={"paths": [str(file)]}).status_code == 200
    # the service the app started: paths 403, a ticket of its dialog is taken
    monkeypatch.setenv("AMEMO_DESKTOP_PIPE", "1")
    got = client.post(ADD, json={"paths": [str(file)]})
    assert got.status_code == 403 and got.json()["code"] == "ticket_required"
    got = client.post(CARE_FIND, json={"paths": [str(tmp_path)]})
    assert got.status_code == 403 and got.json()["code"] == "ticket_required"
    root = tmp_path / "state" / tickets.ADD
    root.mkdir(parents=True, exist_ok=True)
    ticket = "0193b7c2-5e1a-7d40-9f2e-0000000000aa"
    (root / f"{ticket}.ready").write_text(json.dumps({"kind": "files", "paths": [str(file)]}), encoding="utf-8")
    got = client.post(ADD, json={"ticket": ticket})
    assert got.status_code == 200 and got.json()["added"][0]["created"] is False
    got = client.post(ADD, json={"ticket": ticket})
    assert got.status_code == 409 and got.json()["code"] == "ticket_unavailable"


def test_p6_27_the_text_of_a_file_added_from_elsewhere_goes_only_to_the_person_until_for_ai(serve, pg, tmp_path):
    file = tmp_path / "elsewhere" / "a.pdf"
    file.parent.mkdir()
    file.write_bytes(PDF)
    client = _client(serve, tmp_path)
    _person(client)
    oid = client.post(ADD, json={"paths": [str(file)]}).json()["added"][0]["id"]
    text = f"/api/v1/objects/{oid}/versions/1/text"
    content = f"/api/v1/objects/{oid}/versions/1/content"
    assert client.get(text).status_code == 200
    model = _client(serve, tmp_path)                    # no cookie: a program
    for url in (text, content):
        got = model.get(url)
        assert got.status_code == 403 and got.json()["code"] == "person_required", url
    assert model.put(f"/api/v1/objects/{oid}/agents", json={"allowed": True}).status_code == 403
    assert client.put(f"/api/v1/objects/{oid}/agents", json={"allowed": True}).json() == {"allowed": True}
    assert model.get(text).status_code == 200
    assert client.get(f"/api/v1/objects/{oid}").json()["agents"] is True
    assert client.put(f"/api/v1/objects/{oid}/agents", json={"allowed": False}).json() == {"allowed": False}
    assert model.get(text).status_code == 403


def test_p6_3_the_place_of_one_file_comes_only_from_the_person(serve, pg, tmp_path, monkeypatch):
    file = tmp_path / "elsewhere" / "a.pdf"
    file.parent.mkdir()
    file.write_bytes(PDF)
    client = _client(serve, tmp_path)
    _person(client)
    oid = client.post(ADD, json={"paths": [str(file)]}).json()["added"][0]["id"]
    url = f"/api/v1/objects/{oid}/versions/1/place"
    got = client.post(url, json={"paths": [str(file)]}, headers={"X-Amemo-Agent": "model:helper"})
    assert got.status_code == 403 and got.json()["code"] == "person_required"
    assert client.post(url, json={"paths": [str(file)]}).json() == {"state": "in_place"}
    monkeypatch.setenv("AMEMO_DESKTOP_PIPE", "1")
    got = client.post(url, json={"paths": [str(file)]})
    assert got.status_code == 403 and got.json()["code"] == "ticket_required"
