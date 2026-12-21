"""«Показать в папке» (installer spec 2.3, G26): the service resolves the file and leaves its path under a single-use
ticket for the desktop app; the page sends only the document id and edition."""
from pathlib import Path

from amemo import objects

BASE = "/api/v1/documents"


def test_reveal_resolves_the_documents_file_then_the_store_copy(serve, pg, store, tmp_path):
    docs, state = tmp_path / "docs", tmp_path / "state"
    (docs / "Отчёты").mkdir(parents=True)
    original = docs / "Отчёты" / "report.txt"
    original.write_text("A report.", encoding="utf-8")
    client = serve({"AMEMO_DOCS": str(docs), "AMEMO_STATE": str(state)})    # the service makes the schema
    v = objects.ingest(pg, store, docs, "Отчёты/report.txt", agent="person:ann")
    path = f"{BASE}/{v.object_id}/reveal"
    assert client.post(path, json={"version": 1}).status_code == 403          # no person session yet
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()

    def revealed() -> Path:
        response = client.post(path, json={"version": 1})
        assert response.status_code == 200, response.text
        assert set(response.json()) == {"ticket"}
        ready = state / "document-reveal" / (response.json()["ticket"] + ".ready")
        return Path(ready.read_text(encoding="utf-8"))

    assert revealed() == original.resolve()
    original.unlink()
    copy = revealed()
    assert copy.is_file() and copy.is_relative_to((tmp_path / "objects").resolve())
    assert copy.read_text(encoding="utf-8") == "A report."
    for body in ({}, {"version": 1, "path": str(original)}, {"version": "1"}, {"version": 2}):
        assert client.post(path, json=body).status_code in (400, 404, 409), body
