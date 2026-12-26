"""«Добавить» документ (литература, lit-6; спецификация, разделы 6.1 и 6.2): П2.1, П2.3, П6.2, П6.4, П6.5.

Билет и правило пути проверяются без базы; добавление по пути — на службе."""
import json
import os
import socket
import time

import pytest

from amemo import objects, places, sources
from amemo.service import tickets

PDF = (b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj "
       b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")
ADD = "/api/v1/documents/add"


def _ticket(state, paths, *, kind="files", age=0):
    root = state / tickets.ADD
    root.mkdir(parents=True, exist_ok=True)
    ticket = "0193b7c2-5e1a-7d40-9f2e-%012x" % (len(list(root.iterdir())) + 1)
    ready = root / f"{ticket}.ready"
    ready.write_text(json.dumps({"kind": kind, "paths": paths}), encoding="utf-8")
    if age:
        os.utime(ready, (time.time() - age, time.time() - age))
    return ticket


def test_p6_4_a_ticket_works_once_and_not_longer_than_a_minute(tmp_path):
    ticket = _ticket(tmp_path, ["C:\\Docs\\A.pdf"])
    assert tickets.take(tmp_path, ticket) == ("files", ["C:\\Docs\\A.pdf"])
    with pytest.raises(tickets.TicketRefused):
        tickets.take(tmp_path, ticket)                      # once
    old = _ticket(tmp_path, ["C:\\Docs\\B.pdf"], age=61)
    with pytest.raises(tickets.TicketRefused):
        tickets.take(tmp_path, old)                         # the service checks the age itself
    assert not list((tmp_path / tickets.ADD).iterdir())     # the old one is swept, the taken one deleted
    for bad in ("../../etc/passwd", "0193b7c2-5e1a-6d40-9f2e-000000000001", ""):
        with pytest.raises(tickets.TicketRefused):
            tickets.take(tmp_path, bad)


def test_p6_5_a_pasted_txt_a_dot_folder_and_the_state_folder_of_amemo_are_refused(tmp_path):
    good = tmp_path / "docs" / "report.pdf"
    good.parent.mkdir()
    good.write_bytes(PDF)
    (tmp_path / "docs" / "notes.txt").write_text("text")
    (tmp_path / ".hidden").mkdir()
    (tmp_path / ".hidden" / "a.pdf").write_bytes(PDF)
    (tmp_path / "fake.pdf").write_bytes(b"not a pdf")
    state = tmp_path / "state"
    state.mkdir()
    (state / "held.pdf").write_bytes(PDF)
    assert places.allowed(str(good), forbidden=(state,)) == good
    for path, code in ((tmp_path / "docs" / "notes.txt", "path_not_document"),
                       (tmp_path / ".hidden" / "a.pdf", "path_invalid"),
                       (tmp_path / "fake.pdf", "path_not_document"),
                       (state / "held.pdf", "path_in_amemo"),
                       ("report.pdf", "path_invalid"),
                       (tmp_path / "missing.pdf", "path_not_found")):
        with pytest.raises(places.PathRefused) as got:
            places.allowed(str(path), forbidden=(state,))
        assert got.value.code == code, path


def test_p6_2_the_text_of_a_big_file_changed_while_read_is_dropped(tmp_path, monkeypatch):
    file = tmp_path / "big.pdf"
    file.write_bytes(PDF)
    monkeypatch.setattr(objects, "READ_IN_MEMORY", 10)      # the file counts as larger than 256 MB

    def read_and_change(path, suffix=None):
        with open(path, "ab") as f:                          # someone writes the file while amemo reads it
            f.write(b"%% more\n")
        return sources.Extracted(["page one"])

    monkeypatch.setattr(sources, "extract_text", read_and_change)
    digest, _, got = objects._read_once(file)
    assert digest.startswith("sha256:") and got is None      # no text: the row shows «Меняется»
    monkeypatch.setattr(sources, "extract_text", lambda path, suffix=None: sources.Extracted(["page one"]))
    assert objects._read_once(file)[2].pages == ["page one"]


def test_p2_1_p2_3_adding_by_path_copies_nothing_and_asks_no_network(serve, pg, tmp_path, monkeypatch):
    calls = []
    real = socket.socket.connect

    def connect(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6) and address[0] not in ("127.0.0.1", "::1", "localhost"):
            calls.append(address)
        return real(self, address)

    monkeypatch.setattr(socket.socket, "connect", connect)
    monkeypatch.setattr(places, "TEMP_ROOTS", ())            # the folder of the tests itself is a temporary one
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    elsewhere = tmp_path / "Загрузки браузера" / "статья.pdf"
    elsewhere.parent.mkdir()
    elsewhere.write_bytes(PDF)
    got = client.post(ADD, json={"paths": [str(elsewhere)]})
    assert got.status_code == 200, got.text
    body = got.json()
    assert [a["name"] for a in body["added"]] == ["статья.pdf"] and body["refused"] == []
    assert str(tmp_path) not in got.text                     # the answer names no path
    oid = body["added"][0]["id"]
    # П2.1: the store of copies is empty; the place is recorded, added by the person
    store = tmp_path / "objects"
    assert not store.exists() or not any(p.is_file() for p in store.rglob("*"))
    rows = pg.execute("SELECT added_by, value FROM object_place WHERE object_id = %s AND gone_at IS NULL",
                      (oid,)).fetchall()
    assert len(rows) == 1 and rows[0][0].startswith("person:") and rows[0][1].endswith("статья.pdf")
    # the same bytes by a second path: a place, not a version and not an object (П6.1)
    again = tmp_path / "копия.pdf"
    again.write_bytes(PDF)
    second = client.post(ADD, json={"paths": [str(again)]}).json()["added"][0]
    assert second["id"] == oid and second["version"] == 1 and second["created"] is False
    assert pg.execute("SELECT count(*) FROM object_place WHERE object_id = %s AND gone_at IS NULL",
                      (oid,)).fetchone()[0] == 2
    row = next(i for i in client.get("/api/v1/documents").json()["items"] if i["object"] == oid)
    assert row["state"] == "in_place"
    assert calls == []                                       # П2.3: no request to the network without a press
