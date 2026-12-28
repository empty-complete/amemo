"""Ключ доступа (oauth.create_key, session.Guard): приложение без входа OAuth, на основном порту этого компьютера и с
публичного адреса. Ключ открывает дверь, поэтому здесь прежде всего то, чего он не открывает: запись при «Только
читать», чужие кристаллы, прочие адреса службы и местный вход с полным правом у того, кто показал неверный ключ.
Чужие кристаллы — ещё и в test_cloud_access.py (канарейка), копия базы — там же."""
import json
import re
import uuid

import psycopg
import pytest
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.testclient import TestClient

import contract
from amemo import backup, db, ids, oauth, settings, team
from amemo.service import access, http_cloud, mcp, session
from test_cloud_access import (API, BOILER, CLOUD, CLOUD_MCP, INIT, LOCAL_MCP, MCP_HEADERS, PUBLIC, RESOURCE, V1,
                               _approve, _authorize, _choose, _given, _main, _mcp, _open_mcp, _refused, _register,
                               _shown, _sign_in, _token, _tool)
from test_service_core import tokens_file

pytest_plugins = ["test_service_write", "test_cloud_access"]     # фикстуры kb и svc

GRANTS, KEYS = "/cloud-access/grants", "/cloud-access/keys"


def _make(client, **body):
    """«Создать ключ» in the app; without a word more — reading and writing in the main crystal."""
    return client.post(f"{API}/keys", json={"name": "Cursor", **_given(client, write=True), **body})


def _key(client, **body) -> dict:
    made = _make(client, **body)
    assert made.status_code == 201, made.text
    return contract.check(made, KEYS, "post")


def _grants(client) -> dict:
    return contract.check(client.get(f"{API}/grants"), GRANTS)


def test_a_key_is_shown_once_and_by_default_reads_and_writes_on_this_computer(svc, kb):
    """Made while the address on the internet is closed: only by the person, named, with crystals named one by one."""
    assert _make(svc).json()["code"] == "person_required"
    svc.human()
    assert svc.post(f"{API}/keys", json={"name": "x"}, headers={"X-Amemo-Agent": "model:x"}).status_code == 403
    made = _make(svc)
    assert made.status_code == 201 and made.headers["cache-control"] == "no-store"
    key, grant = made.json()["key"], made.json()["grant"]
    assert re.fullmatch(r"amk_[A-Za-z0-9_-]{43}", key) and made.json()["address"] == LOCAL_MCP
    assert (grant["kind"], grant["write"], grant["outside"], grant["redirect_host"]) == ("key", True, False, None)
    assert grant["key_tail"] == key[-4:] and re.fullmatch(r"model:cloud-key-cursor-[0-9a-f]{4}", grant["agent"])
    assert _grants(svc) == {"grants": [grant], "restored": []}
    # the base keeps the hash only, and the state of the address counts sign-ins, not keys
    kept = [str(r) for table in ("oauth_grant", "oauth_token") for r in kb.execute(f"SELECT t::text FROM {table} t")]
    assert len(kept) == 2 and key not in "".join(kept) and oauth.digest(key) in "".join(kept)
    assert svc.get(API).json()["grants"] == 0

    sid = _open_mcp(svc, key, LOCAL_MCP)
    wrote = _tool(svc, key, sid, "amemo_submit", {"proposals": BOILER, "crystal": str(_main(kb))}, LOCAL_MCP)
    assert not wrote.get("isError"), wrote
    record = wrote["structuredContent"]["records"][0]["record_id"]
    assert kb.execute("SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                      "WHERE r.atom_id = %s", (record,)).fetchone()[0] == grant["agent"]
    assert _grants(svc)["grants"][0]["last_used_at"] is not None

    # a name without Latin letters still signs the records of its own app
    assert re.fullmatch(r"model:cloud-key-[0-9a-f]{4}", _key(svc, name="Курсор")["grant"]["agent"])


def test_a_new_key_comes_with_ready_texts_and_its_check_does_not_mark_it_used(svc, monkeypatch):
    """«Подключено» means that the app itself has called. The check of amemo is told by a secret of this process: any
    other X-Amemo-Probe is a use, or a stolen key could read the base unseen."""
    from amemo.agents import connections

    svc.human()
    made = _key(svc)
    key, entry = made["key"], {"type": "http", "url": LOCAL_MCP, "headers": {"Authorization": f"Bearer {made['key']}"}}
    assert json.loads(made["texts"]["mcp_servers"]) == {"mcpServers": {"amemo": entry}}
    assert json.loads(made["texts"]["vscode"]) == {"servers": {"amemo": entry}}
    assert made["texts"]["command"] == (f"claude mcp add --transport http --scope user amemo {LOCAL_MCP} "
                                        f'--header "Authorization: Bearer {key}"')
    assert _key(svc, outside=True)["texts"] is None               # no address yet: nothing to paste

    def check(value):
        return svc.post(f"{API}/keys/check", json={"key": value})

    asked = []
    monkeypatch.setattr(connections, "check_url", lambda url, headers: asked.append((url, headers)) or ("ok", None))
    assert contract.check(check(key), f"{KEYS}/check", "post") == {"ok": True, "reason": "ok", "detail": None}
    assert asked[0][0] == LOCAL_MCP

    def used(**headers):
        assert svc.post(LOCAL_MCP, content=json.dumps(INIT), headers={**MCP_HEADERS, **headers}).status_code == 200
        return next(g for g in _grants(svc)["grants"] if g["id"] == made["grant"]["id"])["last_used_at"]

    assert used(**asked[0][1]) is None
    assert used(**{**asked[0][1], "x-amemo-probe": "1"}) is not None

    monkeypatch.setattr(connections, "check_url", lambda url, headers: ("service_down", "refused"))
    assert check(key).json() == {"ok": False, "reason": "service_down", "detail": "refused"}
    assert check("amk_" + "x" * 43).status_code == check(None).status_code == 404
    closed = check(_key(svc, outside=True)["key"]).json()
    assert closed["reason"] == "address_closed" and not closed["ok"]


def test_what_is_not_said_right_makes_no_key(svc, monkeypatch):
    svc.human()
    nowhere = "0190a000-0000-7000-8000-000000000000"
    for wrong, code in (({"name": " "}, "bad_name"), ({"name": "x" * 61}, "bad_name"), ({"name": None}, "bad_request"),
                        ({"crystals": {}}, "bad_crystals"), ({"crystals": {nowhere: "read"}}, "bad_crystals"),
                        ({"crystals": "all"}, "bad_request"), ({"crystals": [nowhere]}, "bad_request"),
                        ({"own": "write"}, "bad_request"), ({"write": True}, "bad_request")):
        refused = _make(svc, **wrong)
        assert refused.status_code == 400 and refused.json()["code"] == code, wrong
    unnamed = svc.post(f"{API}/keys", json={"name": "Cursor"})          # silence opens no crystal
    assert unnamed.status_code == 400 and unnamed.json()["code"] == "bad_crystals"
    assert _make(svc, replaces=nowhere).status_code == 404
    assert _grants(svc)["grants"] == []
    monkeypatch.setattr(oauth, "MAX_KEYS", 1)
    first = _key(svc)["grant"]["id"]
    many = _make(svc)
    assert many.status_code == 409 and many.json()["code"] == "too_many_keys"
    assert svc.delete(f"{API}/grants/{first}").status_code == 204 and _make(svc).status_code == 201


def test_a_read_only_key_writes_by_no_road(svc, kb):
    """Every tool of the server that is not a read, on both ports, and every other address of the service. The right
    then changes in place, for the session already open; a deleted key stops at the next call."""
    svc.open_()
    made = _key(svc, **_given(svc), outside=True)
    key, one = made["key"], made["grant"]["id"]
    count = "SELECT (SELECT count(*) FROM changeset), (SELECT count(*) FROM atom_use), (SELECT count(*) FROM task)"
    before = kb.execute(count).fetchone()
    sids = {url: _open_mcp(svc, key, url) for url in (LOCAL_MCP, CLOUD_MCP)}
    for url, sid in sids.items():
        for name in mcp.TOOLS:
            if access.CLOUD_TOOLS.get(name) == access.CLOUD_READ:
                continue
            expected = "insufficient_scope" if name in access.CLOUD_TOOLS else "off_for_cloud"
            assert _refused(_tool(svc, key, sid, name, {}, url)) == expected, (url, name)
        submit = _tool(svc, key, sid, "amemo_submit", {"proposals": BOILER, "crystal": str(_main(kb))}, url)
        assert _refused(submit) == "insufficient_scope", url
    assert kb.execute(count).fetchone() == before
    for route in svc.app.routes:
        path = re.sub(r"\{[^}]+\}", "x", route.path)
        for method in route.methods if path != "/mcp" else ():
            answer = svc.request(method, path, headers={"Authorization": f"Bearer {key}"})
            assert answer.status_code in (403, 415), (method, path)         # refused before the route is looked for

    def write(url):
        return _tool(svc, key, sids[url], "amemo_submit", {"proposals": BOILER, "crystal": str(_main(kb))}, url)

    _choose(svc, one, "service", sort="own")
    assert _grants(svc)["grants"][0]["write"] is True and not write(LOCAL_MCP).get("isError")
    _choose(svc, one, "read", sort="own")
    assert _refused(write(LOCAL_MCP)) == _refused(write(CLOUD_MCP)) == "insufficient_scope"
    assert svc.delete(f"{API}/grants/{one}").status_code == 204
    assert _mcp(svc, INIT, key, url=LOCAL_MCP).status_code == _mcp(svc, INIT, key).status_code == 401


def test_who_shows_a_wrong_key_never_comes_in_as_this_computer(svc, kb):
    """Without the header a program of this computer has the full right; with a wrong one it gets 401, even with the
    cookie of the person beside it."""
    svc.open_()
    signed = _sign_in(svc)["access_token"]
    deleted, expired, good = _key(svc), _key(svc), _key(svc)["key"]
    assert svc.delete(f"{API}/grants/{deleted['grant']['id']}").status_code == 204
    kb.execute("UPDATE oauth_token SET expires_at = now() - interval '1 second' WHERE grant_id = %s",
               (expired["grant"]["id"],))

    def call(*headers, path="/mcp"):
        return svc.post(path, content=json.dumps(INIT), headers=[*MCP_HEADERS.items(), *headers])

    for value in (f"Bearer {deleted['key']}", f"Bearer {expired['key']}", f"Bearer amk_{'x' * 43}", "Bearer amk_",
                  f"Bearer {good}x", f"Bearer {signed}", "Bearer sk-other", "Bearer ", "", "Basic a2V5OmFtaw=="):
        refused = call(("Authorization", value))
        assert refused.status_code == 401 and refused.json()["code"] == "auth_required", value
        assert refused.headers["www-authenticate"] == "Bearer" and "amk_" not in refused.text
    assert call(("Authorization", f"Bearer {good}"), ("Authorization", "Bearer x")).status_code == 401
    assert call(("X-API-Key", good)).status_code == 401
    assert call(path=f"/mcp?key={good}").status_code == call(path=f"/mcp?key={good.replace('_', '%5F')}").status_code \
        == 401
    assert svc.get("/api/v1/session", headers={"X-API-Key": good}).status_code == 403
    for value in (f"Bearer {good}", f"bearer  {good}", good):            # the word Bearer is easily left out
        assert call(("Authorization", value)).status_code == 200, value
    assert call().status_code == 200                                     # an own program shows nothing


class _NoBase:
    """The pool of a service whose database does not answer."""

    def connection(self):
        raise psycopg.OperationalError('connection to server at "127.0.0.1", port 5446 failed')


@pytest.mark.parametrize("url, prefix", [(LOCAL_MCP, oauth.KEY_PREFIX), (CLOUD_MCP, oauth.KEY_PREFIX),
                                         (CLOUD_MCP, oauth.ACCESS_PREFIX)])
def test_nobody_is_told_to_make_a_new_key_while_the_base_does_not_answer(tmp_path, url, prefix):
    """The key may be good: not in, but 503 and never «the key is not valid» or «sign in again»."""
    own = settings.load({"AMEMO_DSN": "postgresql:///none", "HOME": str(tmp_path), "USER": "ann"})
    app = Starlette(middleware=[Middleware(session.Guard, settings=own, secret="s")])
    app.state.pool, app.state.cloud_limits = _NoBase(), http_cloud.limits()
    app.state.cloud = oauth.Cloud(enabled=True, public_url=PUBLIC, instance="i")
    refused = _mcp(TestClient(app), INIT, prefix + "a" * 43, url=url)
    assert refused.status_code == 503 and refused.json()["code"] == "db_unavailable", refused.text
    assert "5446" not in refused.text


def test_a_key_of_this_computer_does_not_work_from_the_internet(svc):
    svc.open_()
    here, everywhere = _key(svc)["key"], _key(svc, name="n8n", outside=True)
    assert everywhere["address"] == RESOURCE
    assert _mcp(svc, INIT, here, url=LOCAL_MCP).status_code == 200
    refused = _mcp(svc, INIT, here)
    assert refused.status_code == 401 and "resource_metadata" in refused.headers["www-authenticate"]
    # a tunnel to the main port is the internet too
    through = {**MCP_HEADERS, "Authorization": f"Bearer {here}", "X-Forwarded-For": "1.2.3.4"}
    assert svc.post(LOCAL_MCP, content=json.dumps(INIT), headers=through).status_code == 401
    assert _mcp(svc, INIT, everywhere["key"]).status_code == _mcp(svc, INIT, everywhere["key"], url=LOCAL_MCP
                                                                  ).status_code == 200
    # a new public address ends the sign-ins and says so; a key goes on
    signed = _sign_in(svc)["access_token"]
    assert svc.put(f"{API}/address", json={"address": "https://other.example.ts.net"}).status_code == 200
    assert _mcp(svc, INIT, signed).status_code == 401 and _mcp(svc, INIT, everywhere["key"]).status_code == 200
    assert {g["client_name"]: g["outdated"] for g in _grants(svc)["grants"]} == {"Claude": True, "n8n": False,
                                                                                 "Cursor": False}


def test_a_key_is_not_an_oauth_token(svc, kb):
    """The OAuth addresses are open to the internet: whoever has the key cannot delete it there or change it for a
    token, and a token is not taken for a key."""
    svc.open_()
    key, signed = _key(svc, outside=True)["key"], _sign_in(svc)
    for form in ({"grant_type": "refresh_token", "refresh_token": key},
                 {"grant_type": "authorization_code", "code": key}):
        assert _token(svc, client_id=signed["client_id"], **form).json()["error"] == "invalid_grant"
    for value in (key, signed["access_token"]):
        assert svc.post(f"{CLOUD}/oauth/revoke", data={"token": value}).status_code == 200
    assert _mcp(svc, INIT, key).status_code == 200 and _mcp(svc, INIT, signed["access_token"]).status_code == 401
    # the kinds stay apart by what the base says, not by the letters before the secret
    for made, kind in ((f"{oauth.ACCESS_PREFIX}{'a' * 43}", "key"), (f"{oauth.KEY_PREFIX}{'a' * 43}", "access")):
        kb.execute("INSERT INTO oauth_token (hash, grant_id, kind, expires_at) SELECT %s::text, id, %s::text, "
                   "'infinity'::timestamptz FROM oauth_grant WHERE kind = 'sign_in'", (oauth.digest(made), kind))
        assert _mcp(svc, INIT, made).status_code == _mcp(svc, INIT, made, url=LOCAL_MCP).status_code == 401, kind


@pytest.mark.parametrize("server", ["shared", "team"])
def test_a_key_opens_nothing_on_a_server_of_many_people(serve, kb, tmp_path, server):
    _, key = oauth.create_key(kb, name="Cursor", crystals={str(_main(kb)): "service"}, outside=True)
    if server == "shared":
        client = serve({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-write", "model:bot", True))})
    else:
        team.init(kb)
        client = serve({"AMEMO_PUBLIC_URL": "https://team.example.org"})
    assert _mcp(client, INIT, key, url=LOCAL_MCP).status_code == 401
    assert client.post(f"{API}/keys", json={"name": "x"}, headers={"Authorization": f"Bearer {key}"}).status_code == 401


def test_after_a_restore_the_person_sees_why_and_makes_the_key_anew(svc, kb):
    """A restored copy has no tokens: the row stays, says so, and one press gives a key with the same name and the same
    right in every crystal. An app that signed in again needs no row."""
    svc.open_()
    was = _key(svc, name="Курсор", outside=True)
    inbox, = kb.execute("SELECT crystal FROM catalyst_destination WHERE purpose = 'agent_inbox'").fetchone()
    had = _choose(svc, was["grant"]["id"], "read", crystal=inbox)

    def rights(grant):
        return svc.get(f"{V1}/rights", params={"who": f"grant:{grant}"})
    _sign_in(svc)
    gone = ids.uuid7()                                         # a crystal of the key that no longer exists
    kb.execute("UPDATE oauth_grant SET crystals = crystals || %s::uuid WHERE kind = 'key'", (gone,))
    backup._quiesce(kb)
    kb.execute("UPDATE oauth_grant SET revoked_at = now() - interval '40 days'")
    oauth.prune(kb)                                                  # the row waits for the person, however long
    listed = _grants(svc)
    rows = {g["kind"]: g for g in listed["restored"]}
    assert listed["grants"] == [] and rows["key"]["client_name"] == "Курсор" and rows["sign_in"]["known"] is True
    shown = _shown(had)                                              # the form of the new key starts with these
    opened = {crystal: mode for crystal, mode in shown["crystals"].items() if mode != "deny"}
    assert rows["key"]["rights"] == {**shown, "crystals": opened}
    assert _mcp(svc, INIT, was["key"], url=LOCAL_MCP).status_code == 401
    assert rights(rows["key"]["id"]).status_code == 404

    again = svc.post(f"{API}/keys", json={"replaces": rows["key"]["id"]})
    grant = contract.check(again, KEYS, "post")["grant"]
    assert again.status_code == 201 and again.json()["key"] != was["key"] and grant["id"] != rows["key"]["id"]
    assert (grant["client_name"], grant["write"], grant["outside"]) == ("Курсор", True, True)
    has = rights(grant["id"]).json()
    assert _shown(has) == _shown(had) and str(gone) not in grant["crystals"]
    assert [c["named"] for c in has["crystals"]] == [c["named"] for c in had["crystals"]]
    assert _mcp(svc, INIT, again.json()["key"], url=LOCAL_MCP).status_code == 200
    assert _mcp(svc, INIT, was["key"], url=LOCAL_MCP).status_code == 401
    for other in (rows["key"]["id"], rows["sign_in"]["id"]):         # pressed twice; a chat signs in, it has no key
        assert svc.post(f"{API}/keys", json={"replaces": other}).status_code == 404
    assert [g["kind"] for g in _grants(svc)["restored"]] == ["sign_in"]
    svc.open_()
    _sign_in(svc)
    assert _grants(svc)["restored"] == []

    backup._quiesce(kb)                                              # «Удалить» at such a row only takes it away
    rows = _grants(svc)["restored"]
    assert len(rows) == 2 and all(svc.delete(f"{API}/grants/{g['id']}").status_code == 204 for g in rows)
    assert _grants(svc) == {"grants": [], "restored": []}
    assert svc.delete(f"{API}/grants/{rows[0]['id']}").status_code == 404


def test_a_key_off_after_a_restore_shows_the_rights_the_base_gave_it():
    """The rule of amemo_right_chosen (0099): a crystal has no more than its group, unless it was chosen by name."""
    own, cloud, named, gone = (uuid.uuid4() for _ in range(4))
    row = [None] * 8 + [[own, cloud, named, gone]] + [None] * 4 + ["service", "read", [own, cloud, named], [named]]
    assert oauth._had(row, {own: "own", cloud: "cloud", named: "cloud", uuid.uuid4(): "own"}) == {
        "own": "service", "cloud": "read",
        "crystals": {str(own): "service", str(cloud): "read", str(named): "service"}}


def test_an_app_that_signs_in_again_does_not_hide_another_one_of_this_computer(svc, kb):
    """Desktop apps come back to one address, 127.0.0.1: Codex signed in again, Cursor is still switched off."""
    here = "http://127.0.0.1:33418/callback"

    def sign_in(name):
        _approve(svc, _authorize(svc, _register(svc, uris=(here,), name=name), redirect_uri=here))

    svc.open_()
    sign_in("Codex")
    sign_in("Cursor")
    backup._quiesce(kb)
    svc.open_()
    sign_in("Codex")
    listed = _grants(svc)
    assert [g["client_name"] for g in listed["grants"]] == ["Codex"]
    assert [g["client_name"] for g in listed["restored"]] == ["Cursor"]


def test_the_update_shows_only_the_accesses_that_still_wait(pg, migrations_before):
    """0.1.0a19 kept an access switched off by a restore and showed it nowhere: an app that signed in since then is
    not named after the update."""
    with migrations_before("0088_access_keys.sql"):
        db.migrate(pg)
        for host, name, days, off in (("claude.ai", "Claude", 3, 2), ("claude.ai", "Claude", 1, None),
                                      ("127.0.0.1", "Cursor", 3, 2), ("127.0.0.1", "Codex", 1, None)):
            pg.execute("INSERT INTO oauth_client (id, kind, name, redirect_uris) VALUES (%s, 'dcr', %s, %s) "
                       "ON CONFLICT DO NOTHING", (f"client-{name}", name, [f"https://{host}/cb"]))
            pg.execute("INSERT INTO oauth_grant (id, client, client_name, client_host, agent, scope, crystals, "
                       "resource, created_at, revoked_at, revoked_why) VALUES (%s, %s, %s, %s, 'model:cloud-x', "
                       "'amemo.read', %s, 'r', now() - make_interval(days => %s::int), "
                       "now() - make_interval(days => %s::int), %s)",
                       (ids.uuid7(), f"client-{name}", name, host, [uuid.uuid4()], days, off,
                        "restored" if off else None))
    db.migrate(pg)
    assert [g["client_name"] for g in oauth.switched_off(pg)] == ["Cursor"]
    assert {(g["client_name"], g["kind"]) for g in oauth.grants(pg)} == {("Claude", "sign_in"), ("Codex", "sign_in")}
