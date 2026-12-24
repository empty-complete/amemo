"""Versions of one record: revisions of a cloud row that the server lost (scenario 4 of the stand, r01_rebuilt).
The server is restored from an older copy: the cloud line's head is the newest revision the server confirmed, and
the revisions it lost stand above it with the mark «есть только у вас» (only_yours), until they are sent again."""
from amemo import sync
from amemo.versions import view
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
