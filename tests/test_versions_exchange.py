"""Versions of one record on the real path (plan part 3 with parts 2 and 4): cloud rows that an exchange with the
server of tests/sync_support.py brings, the summary of a crystal, «Обновить мою», sending a version as a proposal
and its outcome. Scenario 1 of the check: own records imported on the server as a bundle, then connected."""
import json
import uuid

import pytest

from amemo import sync, sync_docs
from amemo.versions import actions, store, view
from amemo.versions.errors import VersionError
from sync_support import doc, personal_rows, upload

pytest_plugins = ["test_team_service", "sync_support"]


def own(member, label, **extra) -> uuid.UUID:
    made = member.write(doc(label, **extra), crystal=None)
    return uuid.UUID(str(made["records"][0]["record_id"]))


def head(conn, record_id):
    return conn.execute("SELECT c.id, c.n, c.payload FROM atom_current c WHERE c.atom_id = %s",
                        (record_id,)).fetchone()


def other_state(conn, record_id, agent):
    """The state of the other version shown on my record; None when nothing is shown."""
    shown = view.record_versions(conn, record_id, agent=agent)
    return (shown.get("other") or {}).get("state") if shown else None


def cloud_row(member, record_id):
    return member.conn.execute("SELECT id FROM atom WHERE crystal = %s AND coalesce(origin, id) = %s",
                               (member.crystal, record_id)).fetchone()[0]


@pytest.fixture
def uploaded(two, tmp_path):
    """b's three own records go to the server as a bundle; then b exchanges: three cloud rows beside them."""
    b = two["b"]
    ps = [own(b, f"Запись {i}") for i in range(3)]
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, ps)
    b.exchange()
    return {**two, "ps": ps}


def edit_on_server(two, record_id, label):
    """Member a changes the cloud record through a's own amemo and exchanges; b receives it."""
    a, b = two["a"], two["b"]
    a.exchange()
    local = cloud_row(a, record_id)
    _, n, payload = head(a.conn, local)
    a.write(records=[(local, n, {**payload, "label": {"ru": label}})])
    a.exchange()
    b.exchange()


# --- scenario 1: untouched records are «same» ---

def test_scenario_1_untouched_records_are_same(uploaded):
    b, ps = uploaded["b"], uploaded["ps"]
    before = personal_rows(b.conn)
    summary = store.summary(b.conn, b.crystal)
    assert summary["counts"]["same"] == 3
    assert summary["counts"]["newer"] == summary["counts"]["look"] == summary["counts"]["mine_newer"] == 0
    for p in ps:
        assert other_state(b.conn, p, b.agent) in (None, "same")
        assert view.other_versions(b.conn, [f"atm:{p}"]) == {}
    assert personal_rows(b.conn) == before                   # the exchange and the summary changed no own row


def test_a_member_edit_is_newer_and_update_takes_it(uploaded):
    b, p = uploaded["b"], uploaded["ps"][0]
    edit_on_server(uploaded, p, "Запись 0, новая редакция")
    summary = store.summary(b.conn, b.crystal)
    assert summary["counts"]["newer"] == 1 and summary["counts"]["same"] == 2
    t = cloud_row(b, p)
    rev = head(b.conn, t)[0]
    actions.take(b.conn, f"atm:{p}", {"revision": str(rev), "head": str(head(b.conn, p)[0])}, agent=b.agent)
    assert head(b.conn, p)[2]["label"] == {"ru": "Запись 0, новая редакция"}
    assert store.summary(b.conn, b.crystal)["counts"]["same"] == 3


def test_all_crystals_count_a_record_and_its_cloud_version_once(uploaded):
    from amemo import api
    b = uploaded["b"]
    every = api.record_list(b.conn, limit=100)
    refs = [i["ref"] for i in every["items"]]
    assert every["total"] == len(refs)
    for p in uploaded["ps"]:
        assert f"atm:{p}" in refs and f"atm:{cloud_row(b, p)}" not in refs
    assert api.record_list(b.conn, crystal=str(b.crystal), limit=100)["total"] >= 3     # one crystal: its rows


# --- send: a proposal on the server, its outcome moves the state without a question ---

def _send(b, p):
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    assert preview["blocked"] is None, preview
    return preview, actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                                      "head": str(head(b.conn, p)[0])}, agent=b.agent)


def test_send_waits_as_a_proposal_and_changes_nothing_here(uploaded):
    b, p, server = uploaded["b"], uploaded["ps"][0], uploaded["server"]
    _, _, payload = head(b.conn, p)
    b.write(records=[(p, head(b.conn, p)[1], {**payload, "label": {"ru": "Моя правка"}})], crystal=None)
    mine_before = personal_rows(b.conn)
    t = cloud_row(b, p)
    cloud_before = head(b.conn, t)[0]
    preview, done = _send(b, p)
    assert preview["body"]["label"] == {"ru": "Моя правка"}
    assert done["proposal"] is not None and done["answer"] is not None
    assert personal_rows(b.conn) == mine_before
    assert head(b.conn, t)[0] == cloud_before                           # the main version did not change
    on_server = server.execute("SELECT r.review_state, i.details->>'proposal' FROM atom_revision r JOIN review_item i "
                               "ON i.atom_revision_id = r.id WHERE i.id = %s", (done["proposal"],)).fetchone()
    assert on_server == ("pending", "true")
    # the copy has it with its parents (part 2 stores them from the document; the branches read them)
    assert b.conn.execute("SELECT parents IS NOT NULL FROM atom_revision WHERE atom_id = %s AND "
                          "review_state = 'pending'", (t,)).fetchone() == (True,)
    assert other_state(b.conn, p, b.agent) == "suggested_mine"
    # the strip names the waiting version by its local dot and its sender, read through the real store (svc2-7)
    pending = b.conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND review_state = 'pending'",
                             (t,)).fetchone()[0]
    other = view.record_versions(b.conn, p, agent=b.agent)["other"]
    assert other["suggested"] == str(pending)
    assert other["who"] == view._who(b.conn, *view._author(b.conn, pending))
    # an accepted proposal moves the base to my text: no question afterwards
    admin = uploaded["world"]["admin"]["agent"]
    shown = actions.proposal_preview(server, f"atm:{p}", done["proposal"], agent=admin)
    actions.proposal_answer(server, f"atm:{p}", done["proposal"], {"answer": "take", "heads": shown["heads"]},
                            agent=admin)
    b.exchange()
    assert other_state(b.conn, p, b.agent) in (None, "same")


def test_a_crystal_that_holds_a_card_still_takes_a_version_and_names_its_features(uploaded):
    a, b, p = uploaded["a"], uploaded["b"], uploaded["ps"][0]
    a.write({"kind": "document", "label": {"ru": "Отчёт"}, "bib": {"type": "report", "title": "Отчёт об испытаниях"}})
    a.exchange()                                     # первая карточка: у сервера знак «стоп» для старых клиентов
    _, n, payload = head(b.conn, p)
    b.write(records=[(p, n, {**payload, "label": {"ru": "Правка рядом с карточкой"}})], crystal=None)
    assert _send(b, p)[1]["proposal"] is not None
    assert "features" in sync.features(b.conn, sync.get(b.conn, b.name), agent=b.agent, transport=b.transport)
    b, p, server = uploaded["b"], uploaded["ps"][1], uploaded["server"]
    _, n, payload = head(b.conn, p)
    b.write(records=[(p, n, {**payload, "label": {"ru": "Ветка"}})], crystal=None)
    _, done = _send(b, p)
    actions.proposal_answer(server, f"atm:{p}", done["proposal"], {"answer": "branch"},
                            agent=uploaded["world"]["admin"]["agent"])
    b.exchange()
    assert other_state(b.conn, p, b.agent) == "mine_newer"
    assert store.summary(b.conn, b.crystal)["counts"]["newer"] == 0


def test_send_needs_the_shown_text_a_connection_and_a_new_server(uploaded, monkeypatch):
    b, p = uploaded["b"], uploaded["ps"][2]
    _, n, payload = head(b.conn, p)
    b.write(records=[(p, n, {**payload, "label": {"ru": "Другая"}})], crystal=None)
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    queued = b.conn.execute("SELECT count(*) FROM sync_outbox").fetchone()[0]
    with pytest.raises(VersionError) as e:
        actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": "sha256:" + "0" * 64,
                                          "head": str(head(b.conn, p)[0])}, agent=b.agent)
    assert e.value.code == "digest_mismatch"
    b.transport.cut = True
    assert actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)["blocked"] == \
        "offline"
    with pytest.raises(VersionError) as e:
        actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                          "head": str(head(b.conn, p)[0])}, agent=b.agent)
    assert e.value.code == "needs_connection"
    b.transport.cut = False
    sync.set_state(b.conn, sync.get(b.conn, "team").id, "in_sync")
    assert b.conn.execute("SELECT count(*) FROM sync_outbox").fetchone()[0] == queued     # nothing was queued
    monkeypatch.setattr(sync_docs, "FEATURES", ())
    assert actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)["blocked"] == \
        "old_server"


def test_a_private_record_never_leaves(uploaded):
    b, p = uploaded["b"], uploaded["ps"][0]
    _, n, payload = head(b.conn, p)
    b.write(records=[(p, n, {**payload, "scope": {"visibility": "private"}})], crystal=None)
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    assert preview["blocked"] == "private"
    with pytest.raises(VersionError) as e:
        actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                          "head": str(head(b.conn, p)[0])}, agent=b.agent)
    assert e.value.code == "send_refused"
    assert not [s for s in b.transport.sent if s["path"].endswith("/sync/push") and "propose" in str(s["json"])]


# --- every exchange remembers what the server can do (the stand, mixed 2: an old server before any preview) ---

def _send_offs(value) -> list:
    if isinstance(value, dict):
        return ([value["send_off"]] if "send_off" in value else []) + [x for v in value.values() for x in _send_offs(v)]
    if isinstance(value, list):
        return [x for v in value for x in _send_offs(v)]
    return []


def test_an_exchange_remembers_that_the_server_takes_no_proposals(uploaded):
    b, p = uploaded["b"], uploaded["ps"][2]
    _, n, payload = head(b.conn, p)
    b.write(records=[(p, n, {**payload, "label": {"ru": "Своя правка"}})], crystal=None)

    def older(method, path, answer):
        if path.endswith("/sync/state") and answer.status == 200:
            got = answer.json()
            got.pop("features", None)                       # a server of before the versions: no list at all
            return sync.Answer(answer.status, json.dumps(got).encode(), answer.content_type)
        return answer
    b.transport.rewrite = older
    sync.pull(b.conn, "team", b.transport)                  # no send preview was opened
    assert view.server_ok(b.conn, uuid.UUID(str(b.crystal))) is False
    assert "old_server" in _send_offs(view.record_versions(b.conn, p, agent=b.agent))
    marks = b.conn.execute("SELECT xmin::text FROM meta WHERE key = %s", (f"versions_features:{b.crystal}",)).fetchone()
    sync.pull(b.conn, "team", b.transport)                  # nothing changed: nothing is written
    assert b.conn.execute("SELECT xmin::text FROM meta WHERE key = %s",
                          (f"versions_features:{b.crystal}",)).fetchone() == marks
    b.transport.rewrite = None                              # the server was updated
    b.exchange()
    assert view.server_ok(b.conn, uuid.UUID(str(b.crystal))) is True
    assert "old_server" not in _send_offs(view.record_versions(b.conn, p, agent=b.agent))
