"""Sending my version to a real test server, fix round 5: the answer «send» carries no seen text of its own
(loss-r4-4, loss-r4-8), and a file the server holds by a revision it confirmed is not uploaded again with every
version (actions-r5-4)."""
from amemo import objects
from amemo.versions import store
from test_versions_round3_send import accept, edit_mine, preview_and_send, uploaded  # noqa: F401 — the fixture

pytest_plugins = ["test_team_service", "sync_support"]


def test_loss_r4_8_the_answer_send_carries_no_seen_text(uploaded):  # noqa: F811
    b, p = uploaded["b"], uploaded["ps"][0]
    edit_mine(b, p, {"summary_plain": {"ru": "моё"}})
    preview_and_send(b, p)
    last = store.record_facts(b.conn, p)[0].last
    assert last.answer == "send"
    assert last.seen_key is None and last.seen_revision is None and last.seen_body is None


def test_actions_r5_4_a_file_the_server_holds_is_not_uploaded_again(uploaded):  # noqa: F811
    b, p = uploaded["b"], uploaded["ps"][1]
    (b.docs / "Паспорт.md").write_text("# Паспорт\n\nСтекло 6 мм.\n", encoding="utf-8")
    obj = objects.ingest(b.conn, b.store, b.docs, "Паспорт.md", agent=b.agent)
    edit_mine(b, p, {"attachments": [{"object": f"obj:{obj.object_id}", "object_version": obj.n}]})
    _, done = preview_and_send(b, p, objects=b.store)
    assert any(s["method"] == "PUT" and s["path"].endswith(obj.digest) for s in b.transport.sent)
    accept(uploaded, p, done["proposal"])
    b.exchange()                                 # the server confirmed a revision that cites the file
    edit_mine(b, p, {"summary_plain": {"ru": "одно слово"}})
    before = len(b.transport.sent)
    _, again = preview_and_send(b, p, objects=b.store)
    assert again["proposal"] is not None
    assert not any(s["method"] == "PUT" and s["path"].endswith(obj.digest) for s in b.transport.sent[before:])
