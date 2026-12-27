"""Инструмент amemo_document (литература, lit-16; раздел 11): П5.28, П11.1, П11.2, П11.3, П11.10. Тесты идут
только в CI."""
import json

from amemo import card_proposals, document_tool, objects
from amemo.check.level2 import _Level2
from amemo.check.report import Report
from amemo.service import access
from test_documents_add import PDF
from test_mcp import call, connect, sync
from test_service_write import MD, PERSON, written

pytest_plugins = ["test_service_write", "test_cli"]

V1 = "/api/v1"
BIB = {"type": "book", "title": "Метеостанции", "language": "ru"}


def _card_of_md(kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    result = written(kb, store, docs, {"ref": "@c", "kind": "document", "label": {"ru": "x"}, "bib": BIB,
                                       "sources": [own]}, agent=PERSON)
    return result.records[0]["record_id"], version


def test_p11_1_p11_3_the_card_its_origins_proposals_and_the_text_of_a_file_in_the_documents_folder(kb, store, docs):
    card, version = _card_of_md(kb, store, docs)
    card_proposals.offer(kb, card, {"publisher": {"value": "Гидрометеоиздат"}}, "zotero")
    for ref in (f"atm:{card}", version.ref, MD):
        got = document_tool.read(kb, store, ref)
        assert got["card"] == f"atm:{card}" and got["bib"]["title"] == "Метеостанции"
        assert set(got["origins"]) >= {"title", "type"}
        # fields of a proposal as card_proposals.open_ gives them: [{name, value, current}]
        assert [(f["name"], f["value"]) for p in got["proposals"] for f in p["fields"]] == [
            ("publisher", "Гидрометеоиздат")]
        [file] = got["files"]
        assert file["text"]["pages"] and file["text"]["pages"][0]["page"] == 1
    assert "highlight" not in json.dumps(got) and "annotation" not in json.dumps(got)       # П11.3


def test_p11_2_a_file_of_a_person_elsewhere_gives_no_text_until_for_ai_and_never_a_path(start, kb, store, tmp_path):
    paper = tmp_path / "Загрузки" / "статья.pdf"
    paper.parent.mkdir()
    paper.write_bytes(PDF)
    client = start(person=True)
    added = client.post(f"{V1}/documents/add", json={"paths": [str(paper)]}).json()["added"][0]
    got = document_tool.read(kb, store, f"obj:{added['id']}")
    assert got["files"][0]["text"] is None and str(tmp_path) not in json.dumps(got, ensure_ascii=False)
    objects.set_agents(kb, added["id"], True, by=PERSON)
    got = document_tool.read(kb, store, f"obj:{added['id']}")
    assert got["files"][0]["text"] is not None and str(tmp_path) not in json.dumps(got, ensure_ascii=False)
    # П11.10: the check retells no text of a document closed to AI
    run = _Level2(kb, store, None, Report(), "model:bot")
    assert run.may_read({"object": f"obj:{added['id']}"})
    objects.set_agents(kb, added["id"], False, by=PERSON)
    assert not run.may_read({"object": f"obj:{added['id']}"})
    assert _Level2(kb, store, None, Report(), PERSON).may_read({"object": f"obj:{added['id']}"})


def test_p5_28_without_ref_the_next_drafts_with_a_cursor_and_the_tool_is_closed_to_the_cloud(kb, store, docs, env):
    for i in range(23):
        written(kb, store, docs, {"ref": "@d", "kind": "document", "label": {"ru": f"d{i}"},
                                  "bib": {"type": "book", "title": f"Книга {i}"}}, agent="model:bot")
    first = document_tool.drafts(kb)
    assert len(first["items"]) == 20 and first["cursor"]
    rest = document_tool.drafts(kb, cursor=first["cursor"])
    assert len(rest["items"]) == 3 and rest["cursor"] is None
    assert not {i["card"] for i in first["items"]} & {i["card"] for i in rest["items"]}
    assert access.TOOLS["amemo_document"] == access.LOC and "amemo_document" in access.CLOUD_NEVER

    async def main():
        async with connect(env) as client:
            error, got = await call(client, "amemo_document")
            assert not error and len(got["items"]) == 20
    sync(main)


def test_a_fuzzy_quote_of_a_program_keeps_no_text_of_a_document_closed_to_ai(kb, store, docs, tmp_path):
    """programs-3: the exact words of the document were stored as the anchor and given back by amemo_get."""
    from amemo import check
    from amemo.check import Proposal
    from test_documents_cards import pdf
    # Latin words: the font of the test file has no Cyrillic, its text would read as dots
    paper = pdf(tmp_path / "elsewhere" / "wind.pdf", text="The wind load on the facade is set by the code of practice.")
    v = objects.add_file(kb, store, paper, agent=PERSON).version
    source = {"object": f"obj:{v.object_id}", "object_version": v.n, "digest": v.digest,
              "selectors": [{"type": "page", "value": "1"}],
              "quote": "The wind loda on the facade is set by the code of practice"}
    result = check.submit(kb, store, docs, [Proposal("atom", {"ref": "@p", "kind": "project",
                                                              "label": {"ru": "Фасад"}, "sources": [source]})],
                          agent="model:bot")
    assert result.state == "approved", result.report["issues"]
    assert "quote_fuzzy" in [i["code"] for i in result.report["issues"]]
    anchors = kb.execute("SELECT s.anchor FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
                         "WHERE r.atom_id = %s", (result.records[0]["record_id"],)).fetchall()
    assert anchors == [(None,)]


def test_a_crystal_only_read_elsewhere_does_not_close_amemo_document(kb, store, docs, env, monkeypatch):
    """programs-6: one crystal with the role reader made amemo_document refuse the person's own cards."""
    import uuid

    from amemo.catalyst import scope
    card, _ = _card_of_md(kb, store, docs)
    real = scope.policy_for

    def one_read(conn, owner):
        modes, rest = real(conn, owner)
        return {**modes, uuid.UUID("00000000-0000-7000-8000-000000000001"): "read"}, rest

    monkeypatch.setattr(scope, "policy_for", one_read)

    async def main():
        async with connect(env) as client:
            error, got = await call(client, "amemo_document", ref=f"atm:{card}")
            assert not error and got["card"] == f"atm:{card}"
    sync(main)
