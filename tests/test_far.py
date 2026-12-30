"""«Кратко» (net-9; spec «Кристаллы», «Целиком и кратко»): an hour at home asks a crystal in brief nothing; quiet
writes no retrieval row; the 201st page pushes out the oldest; a word of a page is in no search; the own version
names what it leaves out and pairs without a cloud row."""
import json
import uuid

import pytest

from amemo import api, far, limits, sync
from amemo.ids import uuid7
from amemo.sync import Answer

pytest_plugins = ["test_service_write"]       # фикстуры kb, start

PERSON = "person:ann"


def _note(text: str, **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author", **extra}


# --- no database ---

def test_a_failed_request_says_closed_gone_or_no_connection():
    assert far._failure(sync.SyncError("x", status=403)) == "closed"
    assert far._failure(sync.SyncError("x", state="revoked")) == "closed"
    assert far._failure(sync.SyncError("x", status=404)) == "gone"
    assert far._failure(sync.SyncError("x", state="offline")) == "no_connection"


def test_a_file_of_a_foreign_server_never_runs_as_a_page_of_this_service(monkeypatch):
    import asyncio
    import hashlib
    from types import SimpleNamespace

    from amemo.service import http_far
    page = b"<script>fetch('/api/v1/records')</script>"
    asked = []

    class Hostile(sync.Transport):
        timeout = 60.0

        def request(self, method, path, *, headers=None, **kw):
            asked.append(path)
            return Answer(200, page, "text/html")

    monkeypatch.setattr(far, "brief", lambda conn, cid: SimpleNamespace(name="lab"))
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: Hostile())

    async def call(request, operation, after):
        return after(*operation(None))
    monkeypatch.setattr(http_far, "_far_call", call)

    def get(digest):
        return asyncio.run(http_far.get_object(SimpleNamespace(path_params={"id": "x", "digest": digest})))
    with pytest.raises(far.FarError):              # the bytes are not the file that was asked for
        get("a" * 64)
    hexed = hashlib.sha256(page).hexdigest()
    got = get(hexed)
    assert asked[-1] == f"/api/v1/sync/objects/sha256:{hexed}"
    assert got.media_type == "application/octet-stream" and got.headers["content-disposition"] == "attachment"
    assert got.headers["content-security-policy"] == "sandbox" and got.headers["x-content-type-options"] == "nosniff"

    async def read():
        return b"".join([chunk async for chunk in got.body_iterator])
    assert asyncio.run(read()) == page


@pytest.mark.parametrize("status,code", [(200, None), (404, "not_found"), (0, "needs_connection")])
def test_a_large_file_opens_whole_and_a_refusal_leaves_nothing_behind(monkeypatch, tmp_path, status, code):
    """An ordinary PDF is larger than an answer of a crystal in brief may be: the file has the limit of the server."""
    import hashlib
    import tempfile
    big = b"p" * (limits.FAR_ANSWER_MAX + 1)

    class Server(sync.Transport):
        def request(self, method, path, **kw):
            if not status:
                raise sync.TransportError("no connection")
            return Answer(status, big if status == 200 else b"{}")
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    digest = "sha256:" + hashlib.sha256(big).hexdigest()
    if code is None:
        assert far.object_file(Server(), digest).read_bytes() == big
        return
    with pytest.raises(far.FarError) as e:
        far.object_file(Server(), digest)
    assert e.value.code == code and list(tmp_path.iterdir()) == []


# --- a database ---

class Wire:
    """A recorded transport: every request is kept, answers by the start of the path."""

    def __init__(self, answers: dict):
        self.answers, self.requests, self.timeout = answers, [], 60.0
        self.agents: dict = {}                    # path → the program that asked last

    def request(self, method, path, *, params=None, json_body=None, data=None, headers=None):
        self.requests.append((method, path, dict(params or {})))
        self.agents[path] = (headers or {}).get("X-Amemo-Agent")
        for prefix, (status, body) in self.answers.items():
            if path.startswith(prefix):
                return Answer(status, json.dumps(body).encode())
        return Answer(404, b"{}")


def brief(kb, monkeypatch, answers: dict | None = None):
    from versions_support import cloud_crystal
    lab = cloud_crystal(kb)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync) VALUES "
               "(%s, 'lab', 'https://team.example', 't', %s, 'member', false)", (uuid7(), lab))
    wire = Wire(answers or {})
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: wire)
    return lab, wire


def test_an_hour_at_home_asks_a_crystal_in_brief_nothing(kb, monkeypatch):
    lab, wire = brief(kb, monkeypatch, {"/api/v1/records": (200, {"items": [], "next_cursor": None, "total": 0})})
    called = []
    monkeypatch.setattr(sync, "exchange", lambda conn, name, *a, **kw: called.append(name))
    for second in range(0, 3600, 30):                # the background exchange of an hour, by the clock of the test
        sync.exchange_all(kb, now=float(second))
        if second % 600 == 0:
            api.search(kb, "ножи", agent=PERSON)
            far.recent(kb, lab)
            far.record(kb, lab, uuid.uuid4(), agent=PERSON, kept_only=True)
    assert called == [] and wire.requests == []
    far.records(kb, lab, agent=PERSON, tag="ножи")    # the first click is seen
    assert [r[1] for r in wire.requests] == ["/api/v1/records"]


def test_a_press_closes_a_lost_computer_first_and_a_silent_server_keeps_it_waiting(kb, monkeypatch):
    """keys-access-1: «ждёт связи» of a crystal in brief: no exchange repeats it, the next request there does."""
    from amemo import keys
    from test_person_keys import revoked_tokens, team_token

    lab, wire = brief(kb, monkeypatch, {"/api/v1/records": (200, {"items": [], "next_cursor": None, "total": 0}),
                                        "/api/v1/search": (200, {"items": []})})
    uid = uuid7()
    lost = keys.derive(b"\x05" * 32, "computer").id()
    kb.execute("INSERT INTO computer_key (id, key, person, closing) VALUES (%s, %s, %s, %s)",
               ("I" * 43, lost, uid, [lab]))

    def closing():
        return kb.execute("SELECT closing FROM computer_key WHERE key = %s", (lost,)).fetchone()[0]
    far.records(kb, lab, agent=PERSON, tag="ножи")           # the list of tokens does not answer: the page still opens
    assert [r[1] for r in wire.requests] == ["/api/v1/team/tokens", "/api/v1/records"] and closing() == [lab]
    wire.requests.clear()
    laptop = team_token(uid, "laptop")
    wire.answers["/api/v1/team/tokens"] = (200, {"tokens": [laptop], "device_invitations": []})
    assert far.records(kb, lab, agent=PERSON, tag="ножи")["state"] == "fresh"
    assert [(r[0], r[1]) for r in wire.requests] == [("GET", "/api/v1/team/tokens"), ("GET", "/api/v1/records")]
    assert closing() == [lab]                              # the token is not linked to any key yet
    wire.requests.clear()
    laptop["key"] = lost
    here = team_token(uid, "here", key="M" * 43, current=True)
    wire.answers["/api/v1/team/tokens"] = (200, {"tokens": [laptop, here], "device_invitations": []})
    # Wire uses the first matching prefix. The POST returns only the named token after revocation.
    wire.answers = {"/api/v1/team/tokens/revoke": (200, revoked_tokens(laptop)), **wire.answers}
    far.search(kb, "ножи", agent=PERSON)                      # «Искать в чужих кристаллах» is such a request too
    assert [(r[0], r[1]) for r in wire.requests] == [
        ("GET", "/api/v1/team/tokens"), ("POST", "/api/v1/team/tokens/revoke"), ("GET", "/api/v1/search")]
    assert closing() == []
    wire.requests.clear()
    far.records(kb, lab, agent=PERSON, tag="ножи")           # nothing waits any more: one request
    assert [r[1] for r in wire.requests] == ["/api/v1/records"]


def test_the_key_goes_to_a_crystal_in_brief_with_a_press_and_never_by_itself(kb, monkeypatch):
    """keys-access-2: the statements of the key leave before the request of a press; the state of the server is read
    at most once in ten minutes, «Обновить» of its page reads it anyway. Another base at the address gets nothing."""
    from amemo import keys, person_keys
    base = uuid7()
    state = {"format": sync.FORMAT, "base": str(base), "features": ["keys", "about"], "key_sets": [keys.SET]}
    lab, wire = brief(kb, monkeypatch, {
        "/api/v1/sync/state": (200, state),
        "/api/v1/about": (200, {"crystal": {"id": "x", "name": "Кухня"}, "about": None, "chosen": [], "topics": [],
                                "records": 0}),
        "/api/v1/records": (200, {"items": [], "next_cursor": None, "total": 0})})
    kb.execute("UPDATE remote SET base = %s WHERE crystal = %s", (base, lab))
    sent = []
    monkeypatch.setattr(person_keys, "HOME", ["state"])
    monkeypatch.setattr(person_keys, "_owner", lambda conn, remote: uuid.UUID(int=1))
    monkeypatch.setattr(person_keys, "send", lambda conn, remote, transport, st: sent.append(remote.name))
    monkeypatch.setattr(far, "ASKED", {})
    sync.exchange_all(kb, now=0.0)
    assert sent == [] and wire.requests == []
    far.records(kb, lab, agent=PERSON, tag="ножи")
    far.records(kb, lab, agent=PERSON, tag="ножи")
    assert sent == ["lab"]
    assert [r[1] for r in wire.requests] == ["/api/v1/sync/state", "/api/v1/records", "/api/v1/records"]
    api.crystal_about_fresh(kb, lab, agent=PERSON)
    assert sent == ["lab", "lab"]
    wire.answers["/api/v1/sync/state"] = (200, {**state, "base": str(uuid7())})
    api.crystal_about_fresh(kb, lab, agent=PERSON)
    assert sent == ["lab", "lab"]


def test_a_quiet_search_writes_no_retrieval_row(kb):
    def count():
        return kb.execute("SELECT count(*) FROM retrieval").fetchone()[0]
    before = count()
    api.search(kb, "ножи", agent=PERSON, quiet=True)
    assert count() == before
    api.search(kb, "ножи", agent=PERSON)
    assert count() == before + 1


def test_the_201st_page_pushes_out_the_oldest(kb, monkeypatch):
    lab, _ = brief(kb, monkeypatch)
    wires = [uuid.uuid4() for _ in range(limits.FAR_PAGES + 1)]
    for n, w in enumerate(wires):
        kb.execute("UPDATE far_page SET opened_at = opened_at - interval '1 second' WHERE crystal = %s", (lab,))
        far.keep_page(kb, lab, w, {"payload": _note(f"страница {n}")})
    kept = {r[0] for r in kb.execute("SELECT wire FROM far_page WHERE crystal = %s", (lab,))}
    assert len(kept) == limits.FAR_PAGES and wires[0] not in kept and wires[-1] in kept


def test_a_word_of_a_page_is_in_no_search(kb, monkeypatch):
    lab, _ = brief(kb, monkeypatch)
    far.keep_page(kb, lab, uuid.uuid4(), {"payload": _note("зюзюкалка страницы")})
    assert api.search(kb, "зюзюкалка", agent=PERSON)["items"] == []


def test_the_own_version_names_what_it_leaves_out_and_pairs_without_a_cloud_row(kb, monkeypatch):
    lab, _ = brief(kb, monkeypatch)
    wire = uuid.uuid4()
    other = "atm:01900000-0000-7000-8000-000000000001"
    far.keep_page(kb, lab, wire, {"payload": _note("нож из стекла", about=[other],
                                                   sources=[{"object": "obj:01900000-0000-7000-8000-000000000002"}]),
                                  "status": "verified"})
    with pytest.raises(far.FarError) as refused:
        far.own(kb, lab, wire, agent=PERSON)
    assert refused.value.code == "left_out" and refused.value.extra == {"links": 1, "sources": 1}
    made = far.own(kb, lab, wire, agent=PERSON, sure=True)
    pair = kb.execute("SELECT mine, cloud, found FROM version_pair WHERE crystal = %s AND wire = %s",
                      (lab, wire)).fetchone()
    assert made["created"] and f"atm:{pair[0]}" == made["ref"] and pair[1] is None and pair[2] == "own"
    shown = far.record(kb, lab, wire, agent=PERSON, kept_only=True)
    assert shown["own"] == made["ref"] and shown["exposes"] == {"chats": [], "catalyst": False}
    assert far.own(kb, lab, wire, agent=PERSON)["created"] is False


def test_a_crystal_connected_in_brief_shows_the_topics_of_its_server(kb, monkeypatch):
    lab, wire = brief(kb, monkeypatch, {
        "/api/v1/sync/state": (200, {"format": sync.FORMAT, "features": ["about"]}),
        "/api/v1/about": (200, {"crystal": {"id": "x", "name": "Кухня"}, "about": None, "chosen": [],
                                "topics": [{"name": "ножи", "tag": "ножи", "n": 38}], "records": 38})})
    page = api.crystal_about_fresh(kb, lab, agent=PERSON)       # «Обновить», no exchange ever ran
    assert page["brief"] is True and [t["name"] for t in page["topics"]] == ["ножи"]
    api.crystal_about_fresh(kb, lab, agent=PERSON)
    assert [r[1] for r in wire.requests].count("/api/v1/sync/state") == 1
    # a server without about: the topics are its frequent tags
    kb.execute("DELETE FROM meta WHERE key = %s", (f"versions_features:{lab}",))
    wire.answers = {"/api/v1/sync/state": (200, {"format": sync.FORMAT, "features": []}),
                    "/api/v1/tags": (200, [{"tag": "соль", "count": 4}])}
    assert [t["name"] for t in api.crystal_about_fresh(kb, lab, agent=PERSON)["topics"]] == ["соль"]


def test_a_disconnected_crystal_is_not_brief_and_gets_no_words(kb, monkeypatch):
    from amemo import about
    lab, wire = brief(kb, monkeypatch, {"/api/v1/": (401, {"code": "unauthorized"})})
    kb.execute("UPDATE remote SET token = '', token_id = NULL, sync = false, sync_state = 'detached', "
               "state = 'removed' WHERE crystal = %s", (lab,))     # what remote.remove keeps after «Отключить»
    assert far.names(kb) == [] and far.search(kb, "ножи", agent=PERSON)["groups"] == []
    assert about.kept(kb, lab)["brief"] is False
    with pytest.raises(far.FarError):
        far.records(kb, lab, agent=PERSON, tag="ножи")
    with pytest.raises(sync.SyncError):                # a request of the copy kept here meets 401: still detached
        sync.forward(kb, sync.by_crystal(kb, lab), "GET", "/api/v1/records", None, agent=PERSON)
    assert wire.requests and kb.execute("SELECT sync_state FROM remote WHERE crystal = %s",
                                        (lab,)).fetchone()[0] == "detached"


def test_an_unfinished_connection_of_a18_is_finished_in_full(kb, monkeypatch):
    # the update gives the row of 0.1.0a18 sync = false: nobody chose «кратко», so «Завершить» makes a copy
    cid, base = uuid7(), uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, role) VALUES "
               "(%s, 'store', 'https://team.example', 't', %s, 'Склад', 'member')", (uuid7(), cid))
    wire = Wire({"/api/v1/sync/state": (200, {"format": sync.FORMAT, "base": str(base), "crystal": str(cid)})})
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: wire)
    assert api.remote_finish(kb, "store", agent=PERSON)["keep"] == "full"
    assert kb.execute("SELECT sync FROM remote WHERE name = 'store'").fetchone()[0] is True


def test_brief_in_the_connect_window_never_copies_and_never_hides_an_old_copy(kb, monkeypatch):
    from amemo import remote
    from versions_support import cloud_crystal, write
    # an unfinished connection in brief: nobody asks it, «Завершить» sets it up without a copy
    cid, base = uuid7(), uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, role, sync, sync_state, complete) "
               "VALUES (%s, 'store', 'https://team.example', 't', %s, 'Склад', 'member', false, 'conflict', false)",
               (uuid7(), cid))
    wire = Wire({"/api/v1/sync/state": (200, {"format": sync.FORMAT, "base": str(base), "crystal": str(cid)})})
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: wire)
    assert far.search(kb, "ножи", agent=PERSON)["groups"] == [] and wire.requests == []
    assert api.remote_finish(kb, "store", agent=PERSON)["keep"] == "brief"
    assert kb.execute("SELECT sync FROM remote WHERE name = 'store'").fetchone()[0] is False
    # an old copy with records: «кратко» is refused before the code is spent
    old = cloud_crystal(kb, "kitchen")
    write(kb, _note("нож"), crystal=old)
    monkeypatch.setattr(remote, "preview", lambda *a, **kw: {"connected": False, "detached": True, "label": "kitchen",
                                                             "crystal": {"id": str(old), "name": "kitchen"}})
    monkeypatch.setattr(remote, "add", lambda *a, **kw: pytest.fail("the code is spent"))
    with pytest.raises(remote.RemoteError) as refused:
        api.remote_connect(kb, agent=PERSON, url="https://team.example", code="c" * 20, keep="brief")
    assert refused.value.code == "copy_here"


@pytest.mark.parametrize(("asked", "stays"), [(None, "brief"), ("full", "full")])
def test_a_link_to_a_crystal_kept_in_brief_keeps_it_in_brief(kb, monkeypatch, asked, stays):
    # read-20 brief-1: a new code for a crystal in brief («Доступ закрыт») copied it whole, though nobody chose so
    from amemo import remote
    lab, wire = brief(kb, monkeypatch)
    kb.execute("UPDATE remote SET sync_state = 'revoked' WHERE crystal = %s", (lab,))
    monkeypatch.setattr(remote, "preview", lambda *a, **kw: {"connected": False, "detached": True, "label": "lab",
                                                             "crystal": {"id": str(lab), "name": "lab"}})
    monkeypatch.setattr(remote, "add", lambda *a, **kw: {"name": "lab", "crystal": str(lab), "role": "member"})
    seen = []
    monkeypatch.setattr(sync, "attach", lambda conn, name, *, brief=False: seen.append(brief))
    made = api.remote_connect(kb, agent=PERSON, url="https://team.example", code="c" * 20, keep=asked)
    assert made["keep"] == stays and seen == [stays == "brief"]


def test_the_news_of_a_crystal_in_brief_ask_its_server_nothing(kb, monkeypatch):
    lab, wire = brief(kb, monkeypatch, {"/api/v1/": (200, {"events": []})})
    assert api.crystal_news(kb, lab, owner=None, agent=PERSON)["events"] == []
    api.crystal_read(kb, lab, owner=None, agent=PERSON)
    assert wire.requests == []


def test_the_search_in_others_asks_only_the_named_crystals_and_survives_a_broken_one(kb, monkeypatch):
    from versions_support import cloud_crystal
    lab, wire = brief(kb, monkeypatch, {"/api/v1/search": (200, {"items": []})})
    ways = {"lab": wire}
    for name in ("parked", "store"):
        cid = cloud_crystal(kb, name)
        kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync) VALUES "
                   "(%s, %s, 'https://other.example', 't', %s, 'member', false)", (uuid7(), name, cid))
        ways[name] = Wire({})
    ways["parked"].request = lambda *a, **kw: Answer(200, b"<html>parked</html>", "text/html")
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: ways[name])
    parked = kb.execute("SELECT crystal FROM remote WHERE name = 'parked'").fetchone()[0]
    found = far.search(kb, "ножи", agent=PERSON, crystals=[str(lab), str(parked)])
    assert {g["crystal"]["id"]: g["state"] for g in found["groups"]} == {str(lab): "fresh",
                                                                         str(parked): "no_connection"}
    assert ways["store"].requests == []           # made brief after the hint was shown: not named, not asked


def test_a_program_asks_every_server_under_the_name_it_has_there(kb, monkeypatch):
    lab, wire = brief(kb, monkeypatch, {"/api/v1/session": (200, {"agent": "person:anna"}),
                                        "/api/v1/": (200, {"items": []})})
    far.search(kb, "ножи", agent="model:claude-code")
    far.records(kb, lab, agent="model:claude-code", tag="ножи")
    assert wire.agents["/api/v1/search"] == wire.agents["/api/v1/records"] == "model:claude-code.anna"
    assert [r[1] for r in wire.requests].count("/api/v1/session") == 1
    far.search(kb, "ножи", agent=PERSON)                      # the person has no name of a program
    assert wire.agents["/api/v1/search"] is None


def test_a_model_or_an_agent_gets_403_on_every_far_route(start):
    from test_service_write import V1
    some = uuid.uuid4()
    routes = [("get", f"/crystals/{some}/far/records"), ("get", f"/crystals/{some}/far/records/{some}"),
              ("get", f"/crystals/{some}/far/recent"), ("get", f"/crystals/{some}/far/objects/{'a' * 64}"),
              ("post", f"/crystals/{some}/far/records/{some}/own"), ("get", "/search/far"), ("post", "/search/far")]
    model, person = start(), start(person=True)
    for method, path in routes:
        for client, headers in ((model, {}), (person, {"X-Amemo-Agent": "model:x"})):
            got = getattr(client, method)(f"{V1}{path}", headers=headers,
                                          **({"json": {"q": "x"}} if method == "post" else {}))
            assert (got.status_code, got.json()["code"]) == (403, "person_required"), path
