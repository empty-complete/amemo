"""Sending my version to a real test server, fix round 5: the answer «send» carries no seen text of its own
(loss-r4-4, loss-r4-8), and a file the server holds by a revision it confirmed is not uploaded again with every
version (actions-r5-4), but goes again after a lost answer; a merge whose base text names a file by its twin in
the copy passes on the first click (actions-r5-1)."""
import json

import pytest

from amemo import objects, records, sync
from amemo.ids import uuid7
from amemo.versions import actions, store
from amemo.versions.errors import VersionError
from sync_support import doc, upload
from test_versions_round3_send import (accept, cloud_row, edit_mine, edit_on_server, head, own,  # noqa: F401
                                       preview_and_send, uploaded)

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


def test_actions_r5_4_after_a_lost_answer_the_next_try_uploads_the_file_again(uploaded):  # noqa: F811
    b, p = uploaded["b"], uploaded["ps"][2]
    (b.docs / "Узел.md").write_text("# Узел\n\nКронштейн К-3.\n", encoding="utf-8")
    obj = objects.ingest(b.conn, b.store, b.docs, "Узел.md", agent=b.agent)
    edit_mine(b, p, {"attachments": [{"object": f"obj:{obj.object_id}", "object_version": obj.n}]})
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    b.transport.drop_answer = 1                  # the server takes the proposal, its answer is lost
    with pytest.raises(VersionError) as e:
        actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                          "head": str(head(b.conn, p)[0])}, agent=b.agent, objects=b.store)
    assert e.value.code == "send_unknown"
    # no revision the server confirmed cites the file: that its bytes are kept is not proven, so they go again
    before = len(b.transport.sent)
    _, again = preview_and_send(b, p, objects=b.store)
    assert again["proposal"] is not None
    assert any(s["method"] == "PUT" and s["path"].endswith(obj.digest) for s in b.transport.sent[before:])


def test_actions_r5_1_a_merge_whose_base_names_a_file_by_its_twin_passes_on_the_first_click(two, tmp_path):
    """The scenario of the finding on the test server. The record cites a file F and goes to the server in a bundle
    with its files, so the copy names the file by a twin F' (another id, wire = F) and my own revision names F: the
    text met again after the accepted version is equal by key, not by bytes. On fad687c5 merge settled first and
    hashed the base read from my revision (obj:F), the preview the cloud revision (obj:F'): 409 version_moved on every
    click. That this test fails so on fad687c5 was made sure by a probe run of this file against the amemo package
    of fad687c5 (branch probe/versions-actions, named in the commit)."""
    b, server, admin = two["b"], two["server"], two["world"]["admin"]["agent"]
    (b.docs / "Расчёт.md").write_text("# Расчёт\n\nНагрузка 5 кН.\n", encoding="utf-8")
    obj = objects.ingest(b.conn, b.store, b.docs, "Расчёт.md", agent=b.agent)
    cites = {"sources": [{"object": f"obj:{obj.object_id}", "object_version": obj.n, "digest": obj.digest,
                          "quote": "Нагрузка 5 кН."}]}
    p = records.commit(b.conn, [records.Item("atom", doc("Расчёт узла", summary_plain={"ru": "Кратко"}, **cites))],
                       agent=b.agent).revisions[0].record_id
    upload(b, server, admin, tmp_path, [p], with_files=True)
    b.exchange()
    local = cloud_row(b, p)
    copy_file = b.conn.execute("SELECT object_id FROM sync_object WHERE wire = %s", (obj.object_id,)).fetchone()[0]
    assert copy_file != obj.object_id                                     # the copy names the file by its twin
    assert f"obj:{copy_file}" in str(head(b.conn, local)[2]["sources"])
    edit_mine(b, p, {"label": {"ru": "Расчёт узла А"}})
    _, done = preview_and_send(b, p)
    accept(two, p, done["proposal"])
    b.exchange()                                                         # the accepted text comes back: met again
    edit_on_server(two, p, {"summary_plain": {"ru": "Кратко Бориса"}})
    edit_mine(b, p, {"label": {"ru": "Расчёт узла Б"}})
    other = head(b.conn, local)[0]
    preview = actions.merge_preview(b.conn, f"atm:{p}", {"with": str(other)}, agent=b.agent)
    assert preview["places"] == [], preview["places"]
    done = actions.merge(b.conn, f"atm:{p}", {"with": str(other), "heads": preview["heads"],
                                              "digest": preview["result"]["digest"], "choices": []}, agent=b.agent)
    assert done["answer"] is not None
    body = head(b.conn, p)[2]
    assert body["label"]["ru"] == "Расчёт узла Б" and body["summary_plain"]["ru"] == "Кратко Бориса"


# --- the merge of main 0106887b: an accepted unit marks as known what the answer names, by the ids on the wire ---

def _lost_twin(b, label):
    """A whole record the server lost, as resend_lost queues it (it is no longer in sync_known). Its row in the copy
    has ids of its own, for the wire id belongs to my own record. An edit of a record the server knows is no such
    unit: it goes through the server at once and never waits in the queue."""
    p = own(b, "Своя запись")
    with sync.applying(b.conn, b.crystal):
        made = records.commit(b.conn, [records.Item("atom", doc(label))], agent=b.agent, crystal=b.crystal).revisions[0]
        b.conn.execute("UPDATE atom SET origin = %s WHERE id = %s", (p, made.record_id))
        b.conn.execute("SET LOCAL session_replication_role = replica")      # past the trigger of immutable revisions
        b.conn.execute("UPDATE atom_revision SET origin = %s WHERE id = %s", (uuid7(), made.revision_id))
    return p, made.record_id, made.revision_id


def _known(conn, ref) -> bool:
    return conn.execute("SELECT 1 FROM sync_known WHERE ref = %s AND confirmed", (ref,)).fetchone() is not None


def test_a_twin_record_sent_and_accepted_is_known_by_its_wire_ids(two):
    b = two["b"]
    p, local, rev = _lost_twin(b, "Потерял сервер")
    # only the push, so what is known comes from the answer and not from a pull that brings the text back
    assert sync.push(b.conn, "team", b.transport, store=b.store)["accepted"] == 1
    assert two["server"].execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                                 (p,)).fetchone()[0] == "Потерял сервер"
    assert _known(b.conn, local) and _known(b.conn, rev)
    assert sync.lost_revisions(b.conn, sync.get(b.conn, "team")) == []


def test_a_revision_the_answer_does_not_name_stays_unconfirmed(two):
    b = two["b"]
    _, local, rev = _lost_twin(b, "Без ревизии в ответе")

    def unnamed(method, path, answer):
        if method == "POST" and path.endswith("/sync/push") and answer.status == 200:
            body = json.loads(answer.body)
            for unit in body.get("units") or []:
                for named in unit.get("records") or []:
                    named.pop("revision", None)
            return sync.Answer(200, json.dumps(body).encode(), answer.content_type)
        return answer

    b.transport.rewrite = unnamed
    assert sync.push(b.conn, "team", b.transport, store=b.store)["accepted"] == 1
    b.transport.rewrite = None
    assert _known(b.conn, local)              # the record is named by its wire id
    assert not _known(b.conn, rev)            # its revision is not named: it stays unconfirmed
