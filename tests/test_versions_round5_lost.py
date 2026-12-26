"""Versions of one record: revisions of a cloud row that the server lost (scenario 4 of the stand, r01_rebuilt).
The server is restored from an older copy: the cloud line's head is the newest revision the server confirmed, and
the revisions it lost stand above it with the mark «есть только у вас» (only_yours), until they are sent again."""
import pytest

from amemo import sync
from amemo.versions import actions, view
from amemo.versions.errors import VersionError
from test_versions_rebuild import _lost_revision, doc, labels, twins  # noqa: F401

pytest_plugins = ["test_team_service", "sync_support"]


def cloud_dots(member, own_record, cloud_record):
    shown = view.graph(member.conn, f"atm:{own_record}", agent=member.agent)
    line = next(x for x in shown["versions"] if x["ref"] == f"atm:{cloud_record}")
    return line, {n["id"]: n for n in shown["nodes"] if n["line"] == line["id"]}


def first_revision(conn, record_id):
    return str(conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = 1", (record_id,)).fetchone()[0])


def test_a_revision_the_server_lost_is_marked_and_the_head_is_the_confirmed_one(twins):  # noqa: F811
    b, p, t = twins["b"], twins["p"], twins["t"]
    lost = str(_lost_revision(b, t, "Правка, которой у сервера больше нет"))
    line, dots = cloud_dots(b, p, t)
    assert line["head"] == first_revision(b.conn, t)
    assert dots[lost]["only_yours"] is True and dots[lost]["current"] is False
    assert "take" in dots[lost]["can"] and dots[lost]["has_text"] is True       # its text is here
    assert dots[first_revision(b.conn, t)]["only_yours"] is False


def test_an_edit_not_sent_yet_is_not_marked(twins):  # noqa: F811
    b, p, t = twins["b"], twins["p"], twins["t"]
    b.write(records=[(t, 1, doc("Правка, которая ещё не ушла"))])
    line, dots = cloud_dots(b, p, t)
    unsent = next(i for i, n in dots.items() if i != first_revision(b.conn, t))
    assert dots[unsent]["only_yours"] is False and line["head"] == unsent


def test_nothing_is_marked_before_the_read_after_reconnecting_is_complete(twins):  # noqa: F811
    b, p, t = twins["b"], twins["p"], twins["t"]
    lost = str(_lost_revision(b, t, "Может ещё прийти"))
    b.conn.execute("UPDATE remote SET complete = false")
    line, dots = cloud_dots(b, p, t)
    assert dots[lost]["only_yours"] is False and line["head"] == lost


def test_after_sending_it_again_the_mark_is_gone(twins):  # noqa: F811
    b, p, t = twins["b"], twins["p"], twins["t"]
    lost = str(_lost_revision(b, t, "Отправить снова"))
    assert cloud_dots(b, p, t)[1][lost]["only_yours"] is True
    sync.resend_lost(b.conn, "team", agent=b.agent, transport=b.transport)
    b.exchange()
    line, dots = cloud_dots(b, p, t)
    assert not any(n["only_yours"] for n in dots.values())
    assert labels(b.conn, t)[-1] == "Отправить снова"


# --- a version sent after the server lost the cloud revision it was based on (cloud-walk 1, send:1:2) ---

def own_head(member, record_id):
    return member.conn.execute("SELECT id, n, payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()


def restored_and_edited(twins):  # noqa: F811
    """А's edit n=2 came to Б and Б took it; then the server was restored from a copy without it; Б edits again."""
    b, p, t = twins["b"], twins["p"], twins["t"]
    lost = _lost_revision(b, t, "Правка, которой у сервера больше нет")
    taken = actions.take(b.conn, f"atm:{p}", {"revision": str(lost), "head": str(own_head(b, p)[0])}, agent=b.agent)
    assert taken
    _, n, payload = own_head(b, p)
    b.write(records=[(p, n, {**payload, "summary_plain": {"ru": "Моё дополнение после восстановления"}})], crystal=None)
    return b, p, t, lost


def send(b, p):
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    assert preview["blocked"] is None, preview["blocked"]
    return actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                            "head": str(own_head(b, p)[0])}, agent=b.agent)


def test_a_version_sent_after_a_restore_names_the_base_the_server_confirmed(twins):  # noqa: F811
    b, p, t, lost = restored_and_edited(twins)
    send(b, p)                                   # before: 409 send_refused, «receive the record again»
    server = twins["server"]
    wire = b.conn.execute("SELECT coalesce(origin, id) FROM atom WHERE id = %s", (t,)).fetchone()[0]
    texts = [r[0] for r in server.execute("SELECT payload->'summary_plain'->>'ru' FROM atom_revision "
                                          "WHERE atom_id = %s AND review_state = 'pending'", (wire,))]
    assert "Моё дополнение после восстановления" in texts


def test_a_base_the_server_still_lacks_asks_to_send_what_only_you_have_first(twins, monkeypatch):  # noqa: F811
    b, p, t, lost = restored_and_edited(twins)
    # the copy does not know yet that the base is lost (as before the read after reconnecting was complete)
    with monkeypatch.context() as patch, pytest.raises(VersionError) as refused:
        patch.setattr(view, "server_head", lambda conn, atom: (set(), None))
        send(b, p)
    assert refused.value.code == "base_lost" and refused.value.status == 409
    sync.resend_lost(b.conn, "team", agent=b.agent, transport=b.transport)
    b.exchange()
    send(b, p)                                   # with the lost revision back on the server, the version goes
