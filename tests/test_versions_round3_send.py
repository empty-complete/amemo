"""Sending my version to a real test server, fix round 3: the parent is the taken revision, so accepting merges
(actions-1, fixes-server-1); the preview shows what accepting does and refuses a version that changes nothing
(decision 2); the files it cites go with it (fixes-server-4); a lost answer is kept and named (fixes-server-7)."""
import uuid

import pytest

from amemo.versions import actions, store, view
from amemo.versions.errors import VersionError
from sync_support import doc, upload

pytest_plugins = ["test_team_service", "sync_support"]


def own(member, label, **extra) -> uuid.UUID:
    made = member.write(doc(label, **extra), crystal=None)
    return uuid.UUID(str(made["records"][0]["record_id"]))


def head(conn, record_id):
    return conn.execute("SELECT c.id, c.n, c.payload FROM atom_current c WHERE c.atom_id = %s",
                        (record_id,)).fetchone()


def cloud_row(member, record_id):
    return member.conn.execute("SELECT id FROM atom WHERE crystal = %s AND coalesce(origin, id) = %s",
                               (member.crystal, record_id)).fetchone()[0]


def other_state(conn, record_id, agent):
    shown = view.record_versions(conn, record_id, agent=agent)
    return (shown.get("other") or {}).get("state") if shown else None


@pytest.fixture
def uploaded(two, tmp_path):
    b = two["b"]
    ps = [own(b, f"Запись {i}", summary_plain={"ru": f"Кратко {i}"}) for i in range(3)]
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, ps)
    b.exchange()
    return {**two, "ps": ps}


def edit_mine(b, p, change):
    _, n, payload = head(b.conn, p)
    b.write(records=[(p, n, {**payload, **change})], crystal=None)


def edit_on_server(two, p, change):
    a, b = two["a"], two["b"]
    a.exchange()
    local = cloud_row(a, p)
    _, n, payload = head(a.conn, local)
    a.write(records=[(local, n, {**payload, **change})])
    a.exchange()
    b.exchange()


def preview_and_send(b, p, **kw):
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    assert preview["blocked"] is None, preview
    return preview, actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                                      "head": str(head(b.conn, p)[0])}, agent=b.agent, **kw)


def accept(two, p, proposal):
    server, admin = two["server"], two["world"]["admin"]["agent"]
    shown = actions.proposal_preview(server, f"atm:{p}", proposal, agent=admin)
    assert shown["places"] == [], shown
    actions.proposal_answer(server, f"atm:{p}", proposal, {"answer": "accept", "heads": shown["heads"],
                                                           "digest": shown["digest"], "choices": []}, agent=admin)


def server_body(two, p):
    return two["server"].execute("SELECT payload FROM atom_current WHERE atom_id = %s", (p,)).fetchone()[0]


def test_actions_1_a_version_sent_after_the_cloud_moved_keeps_both_edits(uploaded):
    b, p = uploaded["b"], uploaded["ps"][0]
    edit_mine(b, p, {"label": {"ru": "Моё название"}})
    edit_on_server(uploaded, p, {"summary_plain": {"ru": "Кратко от Анны"}})
    preview, done = preview_and_send(b, p)
    assert preview["parent_proven"] is True and preview["places"] == 0
    assert not any(c.get("field") == "summary_plain" for c in preview["changes"]), preview["changes"]
    unit = next(s for s in reversed(b.transport.sent) if s["path"].endswith("/sync/push"))
    sent = unit["json"]["units"][0]["records"][0]
    assert sent["parent"] != str(head(b.conn, cloud_row(b, p))[0])        # not the head it never had
    accept(uploaded, p, done["proposal"])
    body = server_body(uploaded, p)
    assert body["label"] == {"ru": "Моё название"} and body["summary_plain"] == {"ru": "Кратко от Анны"}
    b.exchange()
    assert other_state(b.conn, p, b.agent) == "newer"                     # Anna's edit is still offered to me


def test_decision_2_a_version_that_changes_nothing_is_not_sent(uploaded):
    b, p = uploaded["b"], uploaded["ps"][1]
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    assert preview["blocked"] == "nothing_new" and preview["changes"] == []
    with pytest.raises(VersionError) as e:
        actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                          "head": str(head(b.conn, p)[0])}, agent=b.agent)
    assert e.value.code == "send_refused" and e.value.extra.get("reason") == "nothing_new"


def test_fixes_server_4_a_new_file_in_my_version_goes_with_it(uploaded):
    from amemo import objects
    b, p = uploaded["b"], uploaded["ps"][2]
    (b.docs / "Схема.md").write_text("# Схема\n\nУзел В.\n", encoding="utf-8")
    obj = objects.ingest(b.conn, b.store, b.docs, "Схема.md", agent=b.agent)
    edit_mine(b, p, {"attachments": [{"object": f"obj:{obj.object_id}", "object_version": obj.n}]})
    preview, done = preview_and_send(b, p, objects=b.store)
    assert preview["files"]
    unit = next(s for s in reversed(b.transport.sent) if s["path"].endswith("/sync/push"))
    assert [o["versions"][0]["digest"] for o in unit["json"]["units"][0]["objects"]] == [obj.digest]
    assert any(s["method"] == "PUT" and s["path"].endswith(obj.digest) for s in b.transport.sent)
    assert done["proposal"] is not None
    # another file in the same text: another digest, the click of the old preview leaves nothing
    (b.docs / "Схема.md").write_text("# Схема\n\nУзел Г.\n", encoding="utf-8")
    newer = objects.ingest(b.conn, b.store, b.docs, "Схема.md", agent=b.agent)
    edit_mine(b, p, {"attachments": [{"object": f"obj:{newer.object_id}", "object_version": newer.n}]})
    again = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    assert again["digest"] != preview["digest"]


def test_read7_files_lists_4_an_unticked_document_in_my_version_stays_here(uploaded):
    """«Отправить мою версию» with a newly cited PDF: no tick, so the version of the file leaves with stored false,
    nothing is uploaded and «Files that leave» does not name it."""
    from amemo import objects
    from samples import make_pdf
    b, p = uploaded["b"], uploaded["ps"][1]
    make_pdf(b.docs / "Отчёт.pdf", ["Сопротивление теплопередаче"])
    obj = objects.ingest(b.conn, b.store, b.docs, "Отчёт.pdf", agent=b.agent)
    edit_mine(b, p, {"attachments": [{"object": f"obj:{obj.object_id}", "object_version": obj.n}]})
    preview, _ = preview_and_send(b, p, objects=b.store)
    assert preview["files"] == []
    unit = next(s for s in reversed(b.transport.sent) if s["path"].endswith("/sync/push"))
    [version] = [v for o in unit["json"]["units"][0]["objects"] for v in o["versions"]]
    assert version["digest"] == obj.digest and version["stored"] is False
    assert not any(s["method"] == "PUT" and s["path"].endswith(obj.digest) for s in b.transport.sent)


def test_fixes_server_7_a_lost_answer_is_kept_and_the_proposal_is_mine(uploaded):
    b, p = uploaded["b"], uploaded["ps"][0]
    edit_mine(b, p, {"label": {"ru": "Потерянный ответ"}})
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    b.transport.drop_answer = 1
    with pytest.raises(VersionError) as e:
        actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                          "head": str(head(b.conn, p)[0])}, agent=b.agent)
    assert e.value.code == "send_unknown"
    (f,) = store.record_facts(b.conn, p)
    assert f.last.answer == "send" and f.last.proposal is not None
    b.exchange()
    assert other_state(b.conn, p, b.agent) == "suggested_mine"
