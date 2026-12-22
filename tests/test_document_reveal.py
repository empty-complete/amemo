"""«Показать в папке» (installer spec 2.3, G26): the service finds the file of that edition in the documents folder —
same size and SHA-256 — and leaves its path under a single-use ticket for the desktop app; the page sends only the
document id and edition. The object store is never shown: without a matching file the answer is a problem."""
from pathlib import Path

from amemo import objects, records
from amemo.records import Item

BASE = "/api/v1/documents"


def test_reveal_selects_only_the_file_of_that_edition(serve, pg, store, tmp_path):
    docs, state = tmp_path / "docs", tmp_path / "state"
    (docs / "Отчёты").mkdir(parents=True)
    original = docs / "Отчёты" / "report.txt"
    original.write_text("A report.", encoding="utf-8")
    client = serve({"AMEMO_DOCS": str(docs), "AMEMO_STATE": str(state)})    # the service makes the schema
    v1 = objects.ingest(pg, store, docs, "Отчёты/report.txt", agent="person:ann")
    # a record cites edition 1, so it stays visible to the owner after edition 2 (visibility.object_sql)
    cited = objects.resolve_sources(pg, store, docs, {"sources": [{"path": "Отчёты/report.txt", "quote": "A report"}]},
                                    agent="person:ann")
    records.commit(pg, [Item("atom", {"ref": "@r", "kind": "fact", "key": "report", "label": {"ru": "Отчёт"},
                                      "summary_plain": {"ru": "Отчёт"}, "sources": cited["sources"]})],
                   [], agent="person:ann")
    path = f"{BASE}/{v1.object_id}/reveal"
    assert client.post(path, json={"version": 1}).status_code == 403          # no person session yet
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()

    def reveal(version):
        return client.post(path, json={"version": version})

    def revealed(version) -> Path:
        response = reveal(version)
        assert response.status_code == 200, response.text
        assert set(response.json()) == {"ticket"}
        ready = state / "document-reveal" / (response.json()["ticket"] + ".ready")
        return Path(ready.read_text(encoding="utf-8"))

    def refused(version):
        response = reveal(version)
        assert response.status_code == 409, response.text
        assert response.json()["code"] == "edition_not_in_documents"

    assert revealed(1) == original.resolve()
    original.write_text("A report, changed.", encoding="utf-8")              # the folder holds another edition now
    refused(1)
    v2 = objects.ingest(pg, store, docs, "Отчёты/report.txt", agent="person:ann")
    assert v2.n == 2
    assert revealed(2) == original.resolve()
    refused(1)
    original.write_text("A report!", encoding="utf-8")                        # same size as v1, other content
    refused(1)
    original.unlink()
    refused(2)
    tickets = sorted(p.read_text(encoding="utf-8") for p in (state / "document-reveal").glob("*.ready"))
    assert tickets and all(Path(t) == original.resolve() for t in tickets)    # never a path in the store
    for body in ({}, {"version": 1, "path": str(original)}, {"version": "1"}, {"version": 3}):
        assert client.post(path, json=body).status_code in (400, 404, 409), body
