"""Sending my version to a real test server, fix round 4: the preview shows the address of a cited web page
(exposure-r4-1), and a failed upload of a cited file is no sent proposal (exposure-r4-2)."""
import pytest

from amemo import objects, sync
from amemo.versions import actions, store
from amemo.versions.errors import VersionError
from test_versions_round3_send import edit_mine, head, preview_and_send, uploaded  # noqa: F401 — the fixture

pytest_plugins = ["test_team_service", "sync_support"]


def test_exposure_r4_1_the_send_preview_shows_the_address_of_a_cited_page(uploaded):  # noqa: F811
    b, p = uploaded["b"], uploaded["ps"][0]
    url = "https://example.org/share?key=s3cr3t"
    page = objects.web(b.conn, url)
    # a web page is a source, not an attachment (an attachment is a file with bytes: attachments.views)
    edit_mine(b, p, {"sources": [{"object": f"obj:{page.object_id}", "object_version": page.n}]})
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    (shown,) = preview["files"]
    assert shown["url"] == url and shown["object"] == f"obj:{page.object_id}" and shown["kind"] == "web"
    assert set(shown) == {"object", "name", "kind", "media_type", "url", "retrieved_at"}


def test_exposure_r4_2_a_failed_upload_sends_nothing_and_marks_no_file(uploaded):  # noqa: F811
    b, p = uploaded["b"], uploaded["ps"][1]
    (b.docs / "Паспорт.md").write_text("# Паспорт\n\nСтекло 6 мм.\n", encoding="utf-8")
    obj = objects.ingest(b.conn, b.store, b.docs, "Паспорт.md", agent=b.agent)
    edit_mine(b, p, {"attachments": [{"object": f"obj:{obj.object_id}", "object_version": obj.n}]})
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    answers = len(store.record_facts(b.conn, p)[0].answers)
    b.transport.rewrite = lambda method, path, answer: \
        sync.Answer(503, b'{"title": "busy"}', "application/json") if method == "PUT" else answer
    with pytest.raises(VersionError) as e:
        actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                          "head": str(head(b.conn, p)[0])}, agent=b.agent, objects=b.store)
    assert e.value.code == "needs_connection"
    assert not any(s["method"] == "POST" and s["path"].endswith("/sync/push") for s in b.transport.sent[-3:])
    assert len(store.record_facts(b.conn, p)[0].answers) == answers
    assert b.conn.execute("SELECT count(*) FROM sync_object WHERE object_id = %s", (obj.object_id,)).fetchone()[0] == 0
    # the connection is back: the same version goes, its bytes first
    b.transport.rewrite = None
    _, done = preview_and_send(b, p, objects=b.store)
    assert done["proposal"] is not None
    assert any(s["method"] == "PUT" and s["path"].endswith(obj.digest) for s in b.transport.sent)
