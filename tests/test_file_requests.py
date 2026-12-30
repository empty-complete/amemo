"""Программа просит файл (литература, lit-16; раздел 6.12): П6.26, П2.3. Правила пути и имени — без базы; запрос,
«Добавить» и «Нет» — на службе (только CI)."""
import json

from amemo import check, file_requests, objects
from amemo.check import Proposal
from test_documents_add import PDF
from test_service_write import fact

pytest_plugins = ["test_service_write"]

BOT = "model:bot"
V1 = "/api/v1"


def test_an_absolute_path_and_a_document_name_are_told_without_opening_the_file():
    assert file_requests.absolute("/home/ann/Загрузки/статья.pdf")
    assert file_requests.absolute("C:\\Users\\ann\\a.pdf") and file_requests.absolute("\\\\server\\share\\a.pdf")
    assert not file_requests.absolute("Статьи/a.pdf")
    assert file_requests.document_name("C:\\Users\\ann\\A.PDF") and file_requests.document_name("/x/b.docx")
    assert not file_requests.document_name("/home/ann/.ssh/id_ed25519") and not file_requests.document_name("/x/a.txt")


def test_the_client_name_comes_from_the_journal_of_connections(tmp_path):
    (tmp_path / "connections-seen.json").write_text(json.dumps({
        "model:bot@claude-code": {"at": "2026-12-26T10:00:00+00:00", "plugin": 3},
        "model:bot@some-tool": {"at": "2026-12-25T10:00:00+00:00", "plugin": None},
        "model:wsl@claude-code@wsl:Debian": {"at": "2026-12-25T10:00:00+00:00", "plugin": 2},
        "model:other@codex": {"at": "2026-12-27T10:00:00+00:00", "plugin": None}}), encoding="utf-8")
    assert file_requests.client_of(tmp_path, BOT) == "Claude Code" == file_requests.client_of(tmp_path, "model:wsl")
    assert file_requests.client_of(tmp_path, "model:nobody") is None
    assert file_requests.client_of(None, BOT) is None


def _cite(kb, store, docs, path, agent=BOT):
    source = {"path": str(path), "selectors": [{"type": "page", "value": "1"}],
              "quote": "Кронштейн крепится к закладной"}
    return check.submit(kb, store, docs, [Proposal("atom", fact(sources=[source]))], agent=agent)


def _codes(result):
    return [i["code"] for i in result.report["issues"]]


def test_p6_26_a_program_asks_the_person_adds_and_the_path_then_resolves(start, kb, store, docs, tmp_path):
    paper = tmp_path / "Загрузки" / "статья.pdf"
    paper.parent.mkdir()
    paper.write_bytes(PDF)
    first = _cite(kb, store, docs, paper)
    assert first.state == "rejected" and "add_in_amemo" in _codes(first)
    [issue] = [i for i in first.report["issues"] if i["code"] == "add_in_amemo"]
    assert "request is in New" in issue["message"]
    again = _cite(kb, store, docs, paper)                   # a repeat folds into the same request
    assert "add_in_amemo" in _codes(again)
    assert kb.execute("SELECT count(*) FROM file_request WHERE state = 'open'").fetchone()[0] == 1
    assert kb.execute("SELECT count(*) FROM object_place").fetchone()[0] == 0     # nothing was read or added

    client = start(person=True)
    listed = client.get(f"{V1}/documents/requests")
    assert listed.status_code == 200, listed.text
    [item] = listed.json()["items"]
    assert item["name"] == "статья.pdf" and item["path"] == str(paper)
    added = client.post(f"{V1}/documents/requests/{item['id']}/accept")
    assert added.status_code == 200, added.text
    [one] = added.json()["added"]
    assert kb.execute("SELECT 1 FROM object_agents WHERE object_id = %s", (one["id"],)).fetchone()
    assert client.get(f"{V1}/documents/requests").json()["items"] == []

    after = _cite(kb, store, docs, paper)                   # the place of the person with «Для агентов» resolves
    assert "add_in_amemo" not in _codes(after), after.report["issues"]


def test_p6_26_no_closes_a_request_and_a_cloud_program_leaves_none(start, kb, store, docs, tmp_path):
    missing = tmp_path / "нет" / "a.pdf"                    # never opened: the request is left without a stat
    _cite(kb, store, docs, missing)
    client = start(person=True)
    [item] = client.get(f"{V1}/documents/requests").json()["items"]
    assert client.post(f"{V1}/documents/requests/{item['id']}/decline").json() == {"declined": 1}
    assert client.post(f"{V1}/documents/requests/{item['id']}/decline").status_code == 404
    cloud = _cite(kb, store, docs, tmp_path / "b.pdf", agent="model:cloud-chat")
    assert "add_in_amemo" in _codes(cloud)
    text = _cite(kb, store, docs, tmp_path / "secret.txt")   # not a document type: refused, nothing asked
    assert "add_in_amemo" in _codes(text)
    assert kb.execute("SELECT count(*) FROM file_request WHERE state = 'open'").fetchone()[0] == 0


def test_an_answer_to_a_program_is_taken_back(start, kb, store, docs, tmp_path):
    """«Вернуть» of «Новое»: the request is open again; the tick this answer gave goes, the document stays, and a tick
    the person had set before is not touched."""
    paper = tmp_path / "Загрузки" / "статья.pdf"
    paper.parent.mkdir()
    paper.write_bytes(PDF)
    _cite(kb, store, docs, paper)
    rid = str(kb.execute("SELECT id FROM file_request").fetchone()[0])
    settings = start(person=True).app.state.settings
    result, allowed = file_requests.give(kb, settings, store, rid, agent="person:ann")
    assert allowed == [result["added"][0]["id"]]
    assert file_requests.reopen(kb, rid, allowed, agent="person:ann")
    assert kb.execute("SELECT state, decided_at FROM file_request").fetchone() == ("open", None)
    assert kb.execute("SELECT count(*) FROM object_agents").fetchone()[0] == 0
    assert kb.execute("SELECT count(*) FROM object").fetchone()[0] == 1
    assert file_requests.reopen(kb, rid, [], agent="person:ann") is False         # nothing is answered any more
    objects.set_agents(kb, allowed[0], True, by="person:ann")
    assert file_requests.give(kb, settings, store, rid, agent="person:ann")[1] == []


def test_after_no_the_same_file_is_not_asked_again_and_the_program_is_told_so(kb, store, docs, tmp_path):
    """programs-7: «Нет» freed the place and the next repeat made a new open request."""
    paper = tmp_path / "Загрузки" / "статья.pdf"
    _cite(kb, store, docs, paper)
    kb.execute("UPDATE file_request SET state = 'declined', decided_at = now()")
    again = _cite(kb, store, docs, paper)
    [issue] = [i for i in again.report["issues"] if i["code"] == "add_in_amemo"]
    assert "answered No" in issue["message"]
    assert kb.execute("SELECT count(*) FROM file_request WHERE state = 'open'").fetchone()[0] == 0
