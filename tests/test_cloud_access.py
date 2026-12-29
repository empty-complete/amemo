"""Доступ из облачных чатов (план 2026-12-15-amemo-cloud-access): вход OAuth службы для облачного клиента.

Облачный запрос в тестах — запрос на облачный порт (http://127.0.0.1:8768): так его видит служба за туннелем.
Человек — cookie своей службы (Sec-Fetch-Site: same-origin на /session). Проверка адреса наружу подменена."""
import base64
import hashlib
import json
import re
import urllib.parse
import uuid

import pytest

import contract
from amemo import oauth
from amemo.service import access

pytest_plugins = ["test_service_write"]  # Supply kb even when running just the cloud checks.

V1 = "/api/v1"
API = f"{V1}/cloud-access"
CLOUD = "http://127.0.0.1:8768"
PUBLIC = "https://amemo.example.ts.net"
RESOURCE = f"{PUBLIC}/mcp"
CALLBACK = "https://claude.ai/api/mcp/auth_callback"
PERSON = {"Sec-Fetch-Site": "same-origin"}
VERIFIER = "v" * 43 + "erifier-0123456789"
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()
INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
FORM = {"Content-Type": "application/x-www-form-urlencoded"}
BOILER = [{"target": "atom", "payload": {           # a note that passes the check
    "kind": "note", "label": {"en": "Boiler inspection"}, "body": {"en": "Check the feed valve"},
    "summary_plain": {"en": "Feed valve inspection"}, "basis": "assumed"}}]


@pytest.fixture
def svc(serve, kb, docs, tmp_path, monkeypatch):
    """Личная служба; human() — cookie человека в клиенте; open_() — доступ включён с адресом PUBLIC."""
    monkeypatch.setattr(oauth, "check_address", lambda cloud, **kw: (True, "ok"))
    client = serve({"AMEMO_DOCS": str(docs), "AMEMO_STATE": str(tmp_path / "state")})

    def human():
        assert client.get(f"{V1}/session", headers=PERSON).status_code == 200

    def open_():
        human()
        assert client.put(f"{API}/address", json={"address": PUBLIC}).status_code == 200
        body = client.post(f"{API}/start").json()
        assert body["state"] == "on" and body["connector_url"] == RESOURCE, body
        return body

    client.human, client.open_ = human, open_
    return client


def _register(client, uris=(CALLBACK,), name="Claude") -> str:
    made = client.post(f"{CLOUD}/oauth/register", json={"redirect_uris": list(uris), "client_name": name})
    assert made.status_code == 201, made.text
    assert made.json()["token_endpoint_auth_method"] == "none"
    return made.json()["client_id"]


def _authorize(client, client_id, *, scope="amemo.read", redirect_uri=CALLBACK, window=True, **extra):
    """The chat's browser opens the sign-in page; first the person goes to connect a site in the app (window)."""
    if window:
        assert client.post(f"{API}/window").status_code == 200
    params = {"response_type": "code", "client_id": client_id, "redirect_uri": redirect_uri,
              "code_challenge": CHALLENGE, "code_challenge_method": "S256", "state": "st-1", "scope": scope,
              "resource": RESOURCE, **extra}
    return client.get(f"{CLOUD}/oauth/authorize", params=params, follow_redirects=False)


def _handle(page) -> str:
    found = re.search(r"request=(amow_[A-Za-z0-9_%-]+)", page.text)
    assert found, page.text
    return urllib.parse.unquote(found.group(1))


def _type_code(client, handle, code):
    """The person types the app's code on the chat's sign-in page."""
    return client.post(f"{CLOUD}/oauth/authorize/wait", content=urllib.parse.urlencode({"request": handle,
                                                                                       "code": code}),
                       headers=FORM, follow_redirects=False)


def _given(client, crystals=None, *, write=False) -> dict:
    """What the person gives an app: reading, or reading and writing, in these crystals (else in the main one)."""
    mode = "service" if write else "read"
    if crystals is None:
        crystals = [client.get(f"{V1}/crystals").json()["crystals"][0]["id"]]
    return {"own": mode, "cloud": mode, "crystals": {str(c): mode for c in crystals}}


def _approve(client, page, *, write=False, crystals=None) -> str:
    """«Разрешить» in the app (it answers with the code), then the code on the sign-in page."""
    waiting = client.get(f"{API}/requests").json()["requests"]
    assert len(waiting) == 1
    done = client.post(f"{API}/requests/{waiting[0]['id']}",
                       json={"decision": "approve", **_given(client, crystals, write=write)})
    assert done.status_code == 200, done.text
    code = done.json()["confirm"]
    typed = _type_code(client, _handle(page), code)
    assert typed.status_code == 303, typed.text
    return code


def _shown(rights) -> dict:
    """The rights on the screen of a sign-in, as the app sends them back."""
    return {"own": rights["own"]["mode"], "cloud": rights["cloud"]["mode"],
            "crystals": {c["id"]: c["mode"] for c in rights["crystals"]}}


def _yes(client, rid):
    """«Разрешить» in the app at once, with the rights the screen starts with."""
    shown = _shown(client.get(f"{API}/requests").json()["rights"])
    return client.post(f"{API}/requests/{rid}", json={"decision": "approve", **shown})


def _code(client, handle) -> str:
    back = client.get(f"{CLOUD}/oauth/authorize/wait", params={"request": handle}, follow_redirects=False)
    assert back.status_code == 303, back.text
    location = back.headers["location"]
    assert location.startswith(CALLBACK + "?")
    query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(location).query))
    assert query["state"] == "st-1" and query["iss"] == PUBLIC
    return query["code"]


def _token(client, **form):
    return client.post(f"{CLOUD}/oauth/token", content=urllib.parse.urlencode(form), headers=FORM)


def _sign_in(client, *, write=False, scope="amemo.read amemo.write", crystals=None) -> dict:
    client_id = _register(client)
    page = _authorize(client, client_id, scope=scope)
    handle = _handle(page)
    _approve(client, page, write=write, crystals=crystals)
    code = _code(client, handle)
    issued = _token(client, grant_type="authorization_code", code=code, redirect_uri=CALLBACK, client_id=client_id,
                    code_verifier=VERIFIER, resource=RESOURCE)
    assert issued.status_code == 200, issued.text
    return {**issued.json(), "client_id": client_id, "code": code}


CLOUD_MCP = f"{CLOUD}/mcp"
LOCAL_MCP = "http://127.0.0.1:8767/mcp"             # the main port: a program of this computer


def _mcp(client, body, token=None, session=None, url=CLOUD_MCP):
    headers = {**MCP_HEADERS, **({"Authorization": f"Bearer {token}"} if token else {}),
               **({"Mcp-Session-Id": session} if session else {})}
    return client.post(url, content=json.dumps(body), headers=headers)


def _open_mcp(client, token, url=CLOUD_MCP) -> str:
    opened = _mcp(client, INIT, token, url=url)
    assert opened.status_code == 200, opened.text
    sid = opened.headers["mcp-session-id"]
    assert _mcp(client, {"jsonrpc": "2.0", "method": "notifications/initialized"}, token, sid, url).status_code == 202
    return sid


def _tool(client, token, sid, name, arguments, url=CLOUD_MCP) -> dict:
    answer = _mcp(client, {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                           "params": {"name": name, "arguments": arguments}}, token, sid, url)
    assert answer.status_code == 200, answer.text
    return answer.json()["result"]


# --- выключено по умолчанию ---

def test_off_by_default_nothing_answers(svc):
    status = svc.get(API).json()
    assert status["enabled"] is False and status["state"] == "off" and status["connector_url"] is None
    for method, path in (("GET", "/.well-known/oauth-protected-resource"), ("GET", "/.well-known/oauth-authorization-server"),
                         ("GET", "/oauth/authorize"), ("POST", "/mcp"), ("GET", "/health"), ("GET", f"{V1}/search")):
        assert svc.request(method, f"{CLOUD}{path}").status_code == 404, path
    # и с адресом, но выключенным доступом
    svc.human()
    svc.put(f"{API}/address", json={"address": PUBLIC})
    assert svc.get(f"{CLOUD}/.well-known/oauth-protected-resource").status_code == 404


def test_oauth_routes_never_answer_on_the_local_port(svc):
    svc.open_()
    for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server",
                 "/oauth/instance"):
        assert svc.get(path).status_code == 404, path


def test_turning_on_and_the_address_are_person_only(svc):
    for path in ("start", "stop", "window", f"requests/{uuid.uuid4()}"):
        refused = svc.post(f"{API}/{path}").json()
        assert refused["code"] == "person_required" and "chat" not in refused["detail"], path   # Claude is an app
    assert svc.put(f"{API}/address", json={"address": PUBLIC}).json()["code"] == "person_required"
    svc.human()
    assert svc.post(f"{API}/start", headers={"X-Amemo-Agent": "model:x"}).json()["code"] == "person_required"
    assert svc.put(f"{API}/address", json={"address": "http://x.example"}).json()["code"] == "bad_address"
    assert svc.put(f"{API}/address", json={"address": "https://x.example:8443"}).json()["code"] == "bad_address"
    assert svc.put(f"{API}/address", json={"address": "https://x.example/mcp"}).json()["code"] == "bad_address"


def test_public_address_normalised():
    assert oauth.public_url("HTTPS://Amemo.Example.ts.net/") == "https://amemo.example.ts.net"
    assert oauth.public_url("https://amemo.example.ts.net:443") == "https://amemo.example.ts.net"
    for bad in ("https://127.0.0.1", "https://user@x.example", "https://x.example?a=1", "ftp://x.example", ""):
        with pytest.raises(oauth.CloudError):
            oauth.public_url(bad)


# --- описание и регистрация ---

def test_metadata_documents(svc):
    svc.open_()
    for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"):
        body = svc.get(f"{CLOUD}{path}").json()
        assert body["resource"] == RESOURCE and body["authorization_servers"] == [PUBLIC]
    server = svc.get(f"{CLOUD}/.well-known/oauth-authorization-server").json()
    assert server["issuer"] == PUBLIC and server["code_challenge_methods_supported"] == ["S256"]
    assert server["token_endpoint_auth_methods_supported"] == ["none"]
    assert server["client_id_metadata_document_supported"] is True
    assert server["authorization_response_iss_parameter_supported"] is True
    assert "offline_access" in server["scopes_supported"]
    assert server["token_endpoint"] == f"{PUBLIC}/oauth/token"
    unauth = _mcp(svc, INIT)
    assert unauth.status_code == 401
    assert f'resource_metadata="{PUBLIC}/.well-known/oauth-protected-resource/mcp"' in \
        unauth.headers["www-authenticate"]
    # a client asks for exactly what the challenge names: with reading alone no chat could ever ask to write
    assert 'scope="amemo.read amemo.write"' in unauth.headers["www-authenticate"]


def test_registration_rejects_bad_redirects(svc):
    svc.open_()
    for uris in ([], ["http://evil.example/cb"], ["https://x.example/cb#frag"], ["javascript:alert(1)"],
                 ["https://u:p@x.example/cb"]):
        made = svc.post(f"{CLOUD}/oauth/register", json={"redirect_uris": uris})
        assert made.status_code == 400 and made.json()["error"] == "invalid_redirect_uri", uris
    assert _register(svc, uris=("http://127.0.0.1:33418/callback",))


# --- вход ---

def test_full_flow_and_no_token_without_the_person(svc):
    svc.open_()
    client_id = _register(svc)
    page = _authorize(svc, client_id)
    assert page.status_code == 200 and "frame-ancestors 'none'" in page.headers["content-security-policy"]
    handle = _handle(page)
    waiting = svc.get(f"{CLOUD}/oauth/authorize/wait", params={"request": handle}, follow_redirects=False)
    assert waiting.status_code == 200 and "amow_" in waiting.text      # ждёт, кода нет
    pending = svc.get(f"{API}/requests").json()["requests"]
    assert pending[0]["client_name"] == "Claude" and pending[0]["redirect_host"] == "claude.ai"
    assert "confirm" not in pending[0]                               # the app never shows the code
    assert pending[0]["known"] is True and pending[0]["name_unverified"] is False
    # из облака не одобрить, и не человеку тоже
    assert svc.post(f"{CLOUD}{API}/requests/{pending[0]['id']}",
                    json={"decision": "approve"}).status_code == 404
    assert svc.post(f"{API}/requests/{pending[0]['id']}", json={"decision": "approve"},
                    headers={"X-Amemo-Agent": "model:x"}).json()["code"] == "person_required"
    _approve(svc, page)
    code = _code(svc, handle)
    second = svc.get(f"{CLOUD}/oauth/authorize/wait", params={"request": handle}, follow_redirects=False)
    assert second.status_code == 200 and "code=" not in second.text            # второго кода нет
    issued = _token(svc, grant_type="authorization_code", code=code, redirect_uri=CALLBACK, client_id=client_id,
                    code_verifier=VERIFIER, resource=RESOURCE)
    assert issued.status_code == 200, issued.text
    body = issued.json()
    assert body["token_type"] == "Bearer" and body["expires_in"] == 3600 and body["scope"] == "amemo.read"
    assert issued.headers["cache-control"] == "no-store"
    sid = _open_mcp(svc, body["access_token"])
    found = _tool(svc, body["access_token"], sid, "amemo_search", {"query": "станция"})
    assert not found.get("isError"), found
    grants = svc.get(f"{API}/grants").json()["grants"]
    assert re.fullmatch(r"model:cloud-claude\.ai-[0-9a-f]{4}", grants[0]["agent"]) and grants[0]["write"] is False
    assert grants[0]["redirect_host"] == "claude.ai"
    assert grants[0]["request_id"] == pending[0]["id"]
    assert grants[0]["last_used_at"] is not None


def test_the_sign_in_page_names_the_app_and_where_to_go():
    """The place and the two buttons are called as in the app; Claude and ChatGPT are apps, no page says «чат»."""
    from amemo.service import http_cloud

    words = {"ru": ("Настройки → Приложения", "«Посмотреть»", "«Разрешить»", "Вернитесь в Claude"),
             "en": ("Settings → Apps", "“Look”", "“Allow”", "Go back to Claude")}
    for language, (place, look, allow, back) in words.items():
        pages = {kind: http_cloud._page(language, kind, client="Claude", handle="amow_x").body.decode()
                 .replace("&nbsp;", " ")
                 for kind in ("waiting", "code", "refused", "done", "expired", "unknown", "error")}
        assert place in pages["waiting"] and place in pages["refused"]
        assert look in pages["waiting"] and allow in pages["waiting"] and back in pages["expired"]
        for kind, page in pages.items():
            text = re.sub(r"<style>.*?</style>|<[^>]+>", " ", page, flags=re.S).lower()
            assert not re.search(r"\b(чат|chat)", text) and "{" not in text, (language, kind)   # not «начат»


def test_the_code_page_asks_for_the_code_once():
    """One label over the field, and a wrong code is told under it, tied to the field."""
    from amemo.service import http_cloud

    page = http_cloud._page("ru", "code", client="Claude", handle="amow_x", detail="Код не подошёл.").body.decode()
    assert page.count("Введите код") == 1 and page.count("<label for=code>") == 1
    assert "aria-describedby=wrong" in page and "id=wrong role=alert" in page


def test_deny_redirects_with_access_denied(svc):
    svc.open_()
    handle = _handle(_authorize(svc, _register(svc)))
    rid = svc.get(f"{API}/requests").json()["requests"][0]["id"]
    assert svc.post(f"{API}/requests/{rid}", json={"decision": "deny"}).status_code == 200
    back = svc.get(f"{CLOUD}/oauth/authorize/wait", params={"request": handle}, follow_redirects=False)
    query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(back.headers["location"]).query))
    assert back.status_code == 303 and query["error"] == "access_denied" and "code" not in query


def test_foreign_redirect_and_unknown_client_get_a_page_not_a_redirect(svc):
    svc.open_()
    client_id = _register(svc)
    for page in (_authorize(svc, client_id, redirect_uri="https://evil.example/cb"),
                 _authorize(svc, client_id, redirect_uri=CALLBACK + "/"),
                 _authorize(svc, "amcl_unknown-client-0000")):
        assert page.status_code == 400 and "location" not in page.headers
    assert svc.get(f"{API}/requests").json()["requests"] == []


def test_pkce_s256_is_required_and_errors_go_back_to_the_client(svc):
    svc.open_()
    client_id = _sign_in(svc)["client_id"]             # a client with a live grant gets errors back by redirect
    for extra in ({"code_challenge_method": "plain"}, {"code_challenge": "short"}, {"response_type": "token"},
                  {"resource": "https://other.example/mcp"}):
        back = _authorize(svc, client_id, **extra)
        assert back.status_code == 303, extra
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(back.headers["location"]).query))
        assert back.headers["location"].startswith(CALLBACK) and query["state"] == "st-1" and query["error"]


def test_wrong_verifier_and_code_reuse(svc):
    svc.open_()
    client_id = _register(svc)
    page = _authorize(svc, client_id)
    handle = _handle(page)
    _approve(svc, page)
    code = _code(svc, handle)
    wrong = _token(svc, grant_type="authorization_code", code=code, redirect_uri=CALLBACK, client_id=client_id,
                   code_verifier="w" * 43)
    assert wrong.status_code == 400 and wrong.json()["error"] == "invalid_grant"
    again = _token(svc, grant_type="authorization_code", code=code, redirect_uri=CALLBACK, client_id=client_id,
                   code_verifier=VERIFIER)
    assert again.status_code == 400 and again.json()["error"] == "invalid_grant"
    assert svc.get(f"{API}/grants").json()["grants"] == []             # повтор кода отозвал доступ


def test_code_reuse_after_success_revokes_the_tokens(svc):
    svc.open_()
    signed = _sign_in(svc)
    again = _token(svc, grant_type="authorization_code", code=signed["code"], redirect_uri=CALLBACK,
                   client_id=signed["client_id"], code_verifier=VERIFIER)
    assert again.status_code == 400
    assert _mcp(svc, INIT, signed["access_token"]).status_code == 401


def test_refresh_rotates_and_reuse_revokes_the_chain(svc, monkeypatch):
    monkeypatch.setattr(oauth, "REFRESH_GRACE", oauth.timedelta(0))    # no retry window: any replay is theft
    svc.open_()
    signed = _sign_in(svc)
    fresh = _token(svc, grant_type="refresh_token", refresh_token=signed["refresh_token"],
                   client_id=signed["client_id"])
    assert fresh.status_code == 200, fresh.text
    new = fresh.json()
    assert new["refresh_token"] != signed["refresh_token"] and new["access_token"] != signed["access_token"]
    assert _mcp(svc, INIT, new["access_token"]).status_code == 200
    replay = _token(svc, grant_type="refresh_token", refresh_token=signed["refresh_token"],
                    client_id=signed["client_id"])
    assert replay.status_code == 400 and replay.json()["error"] == "invalid_grant"
    assert _mcp(svc, INIT, new["access_token"]).status_code == 401       # вся цепочка отозвана
    dead = _token(svc, grant_type="refresh_token", refresh_token=new["refresh_token"], client_id=signed["client_id"])
    assert dead.status_code == 400


def test_revoked_grant_stops_at_once(svc):
    svc.open_()
    signed = _sign_in(svc)
    assert _mcp(svc, INIT, signed["access_token"]).status_code == 200
    grant = svc.get(f"{API}/grants").json()["grants"][0]["id"]
    assert svc.delete(f"{API}/grants/{grant}", headers={"X-Amemo-Agent": "model:x"}).status_code == 403
    assert svc.delete(f"{API}/grants/{grant}").status_code == 204
    assert _mcp(svc, INIT, signed["access_token"]).status_code == 401


def test_turning_off_and_a_new_address_stop_the_tokens(svc):
    svc.open_()
    signed = _sign_in(svc)
    assert svc.post(f"{API}/stop").json()["state"] == "off"
    assert _mcp(svc, INIT, signed["access_token"]).status_code == 404
    svc.post(f"{API}/start")
    assert _mcp(svc, INIT, signed["access_token"]).status_code == 200
    svc.put(f"{API}/address", json={"address": "https://other.example.ts.net"})
    assert _mcp(svc, INIT, signed["access_token"]).status_code == 401    # другой ресурс — токен не его


# --- объём ---

def test_read_only_cannot_write_and_never_gets_maintenance_tools(svc):
    svc.open_()
    signed = _sign_in(svc, write=False)
    token = signed["access_token"]
    sid = _open_mcp(svc, token)
    refused = _tool(svc, token, sid, "amemo_helpful", {"retrieval_id": "x", "refs": []})
    assert refused["isError"] and refused["structuredContent"]["code"] == "insufficient_scope"
    # the app tells the person where the right is, by its name on the screen
    for name in ("Settings → Apps → this app → Crystals", "«Read and write»",
                 "Настройки → Приложения → это приложение → Кристаллы", "«Читать и писать»"):
        assert name in refused["structuredContent"]["detail"]
    hook = _tool(svc, token, sid, "amemo_hook", {"event": "SessionStart"})
    assert hook["isError"] and hook["structuredContent"]["code"] == "off_for_cloud"


def test_write_scope_needs_the_person_choice(svc):
    svc.open_()
    signed = _sign_in(svc, write=True)
    assert signed["scope"] == "amemo.read amemo.write"
    sid = _open_mcp(svc, signed["access_token"])
    hook = _tool(svc, signed["access_token"], sid, "amemo_link_changes", {})
    assert hook["isError"] and hook["structuredContent"]["code"] == "off_for_cloud"
    assert svc.get(f"{API}/grants").json()["grants"][0]["write"] is True


def test_the_person_decides_the_scope_not_the_chat_and_every_token_answer_names_it(svc):
    svc.open_()
    asked_less = _sign_in(svc, write=True, scope="amemo.read")
    asked_more = _sign_in(svc, write=False, scope="amemo.read amemo.write")
    for signed, given in ((asked_less, "amemo.read amemo.write"), (asked_more, "amemo.read")):
        assert signed["scope"] == given
        # a chat repeats the words of its first request, or fewer: the access goes on and the answer names the real one
        for words in ({}, {"scope": "amemo.read"}, {"scope": "amemo.read amemo.write offline_access"}):
            fresh = _token(svc, grant_type="refresh_token", refresh_token=signed["refresh_token"],
                           client_id=signed["client_id"], **words)
            assert fresh.status_code == 200 and fresh.json()["scope"] == given, (words, fresh.text)
            signed = {**signed, **fresh.json()}


def _choose(client, grant, mode, *, crystal=None, sort=None) -> dict:
    """The page «Crystals» of an app: one choice of the person (PUT /rights)."""
    who = f"grant:{grant}"
    page = client.get(f"{V1}/rights", params={"who": who}).json()
    where = {"sort": sort} if crystal is None else {"crystal": str(crystal)}
    changed = client.put(f"{V1}/rights", json={"version": page["version"], "who": who, "mode": mode, **where})
    assert changed.status_code == 200, changed.text
    return contract.check(changed, "/rights", "put")


def test_the_person_changes_the_rights_of_a_connected_chat_in_place(svc, kb):
    """A chat that only reads the main crystal: one change repairs it, with the same token and in the session already
    open; back to less works the same way."""
    from amemo import crystals

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    theirs = _note(kb, "copper valve theirs", crystal=team)
    signed = _sign_in(svc)
    token, sid = signed["access_token"], _open_mcp(svc, signed["access_token"])
    grant = svc.get(f"{API}/grants").json()["grants"][0]
    one, main, rights_ = grant["id"], grant["crystals"][0], f"{V1}/rights"

    def seen() -> set:
        found = _tool(svc, token, sid, "amemo_search", {"query": "copper valve", "limit": 50})
        return {item["ref"] for item in found["structuredContent"]["items"]}

    def write():
        return _tool(svc, token, sid, "amemo_submit", {"proposals": BOILER, "crystal": main})

    assert theirs not in seen() and _refused(write()) == "insufficient_scope"
    # only the person, only from this computer, only an access there is
    change = {"version": svc.get(rights_, params={"who": f"grant:{one}"}).json()["version"], "who": f"grant:{one}",
              "crystal": main, "mode": "service"}
    assert svc.put(rights_, json=change, headers={"X-Amemo-Agent": "model:x"}).json()["code"] == "person_required"
    assert svc.put(f"{CLOUD}{rights_}", json=change).status_code == 404
    assert svc.put(rights_, json={**change, "who": f"grant:{uuid.uuid4()}"}).status_code == 404
    assert svc.put(rights_, json={**change, "who": "grant:mine"}).status_code == 400
    assert theirs not in seen() and _refused(write()) == "insufficient_scope"

    assert svc.put(rights_, json=change).status_code == 200
    _choose(svc, one, "read", crystal=team)
    changed = svc.get(f"{API}/grants").json()["grants"][0]
    assert changed["write"] is True and set(changed["crystals"]) == {main, team}
    assert theirs in seen() and not write().get("isError")
    into = _tool(svc, token, sid, "amemo_submit", {"proposals": BOILER, "crystal": team})
    assert _refused(into) == "crystal_read_only"                     # reading in one, writing in the other
    assert "Settings → Apps → this app → Crystals" in into["structuredContent"]["detail"]
    fresh = _token(svc, grant_type="refresh_token", refresh_token=signed["refresh_token"],
                   client_id=signed["client_id"], scope="amemo.read")
    assert fresh.json()["scope"] == "amemo.read amemo.write"
    token = fresh.json()["access_token"]                             # the refreshed token goes on in the same session

    _choose(svc, one, "read", crystal=main)
    assert theirs in seen() and _refused(write()) == "insufficient_scope"
    _choose(svc, one, "deny", crystal=team)
    assert theirs not in seen()
    assert svc.delete(f"{API}/grants/{one}").status_code == 204
    assert svc.get(rights_, params={"who": f"grant:{one}"}).status_code == 404


def test_cloud_tool_table_is_an_explicit_allow_list():
    """Only tools whose answers cloud_scope filters; writes are notes only (review P3: no review queue, no file
    intake, no tasks); every cloud tool exists and reads or writes as the role table says."""
    reads = {n for n, v in access.CLOUD_TOOLS.items() if v == "read"}
    writes = {n for n, v in access.CLOUD_TOOLS.items() if v == "write"}
    assert writes == {"amemo_submit", "amemo_helpful", "amemo_move"}
    assert all(access.TOOLS[n].role == access.READER for n in reads)
    assert all(access.TOOLS[n].role == access.MEMBER for n in writes)
    for never in ("amemo_review_resolve", "amemo_review_claim", "amemo_mark_object", "amemo_task_claim",
                  "amemo_tasks", "amemo_object_status", "amemo_hook"):
        assert access.cloud_tool_refusal(never, write=True).code == "off_for_cloud", never
    assert access.cloud_tool_refusal("amemo_search", write=False) is None
    assert access.cloud_tool_refusal("amemo_submit", write=False).code == "insufficient_scope"
    assert access.cloud_tool_refusal("amemo_submit", write=True) is None
    assert access.cloud_tool_refusal("amemo_keeper_note", write=True).code == "off_for_cloud"


# --- откуда пришёл запрос ---

def test_cloud_request_is_never_the_person(svc):
    svc.open_()                                   # в клиенте теперь cookie человека — его шлют и в облако
    assert svc.get(f"{CLOUD}{V1}/session").status_code == 404
    assert svc.post(f"{CLOUD}{API}/stop").status_code == 404
    assert svc.get(API).json()["enabled"] is True
    signed = _sign_in(svc)
    answer = _mcp(svc, INIT, signed["access_token"])
    assert "set-cookie" not in answer.headers


def test_forged_local_headers_on_the_main_port_require_sign_in(svc):
    svc.open_()
    for headers in ({"X-Forwarded-For": "127.0.0.1"}, {"Forwarded": "for=127.0.0.1"},
                    {"CF-Connecting-IP": "127.0.0.1"}, {"Tailscale-User-Login": "x"},
                    {"Host": "amemo.example.ts.net"}):
        answer = svc.post("/mcp", content=json.dumps(INIT), headers={**MCP_HEADERS, **headers})
        assert answer.status_code == 401, headers
        assert svc.get(f"{V1}/session", headers=headers).status_code == 404, headers
    assert svc.post("/mcp", content=json.dumps(INIT), headers=MCP_HEADERS).status_code == 200   # своя машина


def test_cloud_host_and_origin_are_checked(svc):
    svc.open_()
    assert svc.get(f"{CLOUD}/.well-known/oauth-protected-resource",
                   headers={"Host": "evil.example"}).status_code == 421
    assert svc.get(f"{CLOUD}/.well-known/oauth-protected-resource",
                   headers={"Host": "amemo.example.ts.net"}).status_code == 200
    # Origin is not a cloud check: no cookie is read there, and chat servers may send their own site (review P3)
    assert svc.get(f"{CLOUD}/.well-known/oauth-protected-resource",
                   headers={"Origin": "https://claude.ai"}).status_code == 200
    signed = _sign_in(svc)
    with_origin = svc.post(f"{CLOUD}/mcp", content=json.dumps(INIT),
                           headers={**MCP_HEADERS, "Authorization": f"Bearer {signed['access_token']}",
                                    "Origin": "https://chatgpt.com"})
    assert with_origin.status_code == 200, with_origin.text
    assert "set-cookie" not in with_origin.headers


def test_rate_limits_per_route(svc):
    svc.open_()
    codes = [svc.post(f"{CLOUD}/oauth/register", json={"redirect_uris": [CALLBACK]}).status_code
             for _ in range(12)]
    assert codes[:10] == [201] * 10 and codes[10] == 429
    wrong = [_mcp(svc, INIT, "amo_" + "x" * 43).status_code for _ in range(31)]
    assert wrong[:30] == [401] * 30 and wrong[30] == 429


def test_secrets_are_stored_as_hashes(svc, kb):
    svc.open_()
    signed = _sign_in(svc)
    stored = [r[0] for r in kb.execute("SELECT hash FROM oauth_token")]
    assert signed["access_token"] not in stored and oauth.digest(signed["access_token"]) in stored
    assert kb.execute("SELECT count(*) FROM oauth_request WHERE code_hash = %s",
                      (signed["code"],)).fetchone()[0] == 0


def test_cimd_client_document(svc, monkeypatch):
    svc.open_()
    url = "https://chatgpt.com/oauth/client.json"
    monkeypatch.setattr(oauth, "fetch_cimd", lambda u: ("ChatGPT", ("https://chatgpt.com/connector_platform_oauth_redirect",))
                        if u == url else None)
    page = _authorize(svc, url, redirect_uri="https://chatgpt.com/connector_platform_oauth_redirect")
    assert page.status_code == 200, page.text
    assert svc.get(f"{API}/requests").json()["requests"][0]["client_host"] == "chatgpt.com"


def test_cimd_fetch_refuses_local_and_mismatched_documents(monkeypatch):
    assert oauth.fetch_cimd("http://x.example/c.json") is None
    assert oauth.fetch_cimd("https://x.example/") is None
    monkeypatch.setattr(oauth, "_public_host", lambda host: False)
    assert oauth.fetch_cimd("https://localhost/c.json") is None
    monkeypatch.setattr(oauth, "_public_host", lambda host: True)
    monkeypatch.setattr(oauth, "_fetch", lambda url, **kw: json.dumps(
        {"client_id": "https://other.example/c.json", "redirect_uris": [CALLBACK]}).encode())
    assert oauth.fetch_cimd("https://x.example/c.json") is None


def test_not_available_on_a_shared_token_service(serve, kb, tmp_path):
    path = tmp_path / "tokens.toml"
    from amemo import settings
    path.write_text(f'[[token]]\nhash = "{settings.token_hash("t")}"\nagent = "model:x"\nwrite = true\n')
    client = serve({"AMEMO_TOKENS": str(path)})
    assert client.get(API, headers={"Authorization": "Bearer t"}).status_code == 404


def test_access_log_drops_the_oauth_query():
    import logging

    from amemo.service import http_cloud

    record = logging.LogRecord("uvicorn.access", logging.INFO, "x", 1, '%s - "%s %s HTTP/%s" %d',
                               ("127.0.0.1:1", "GET", "/oauth/authorize/wait?request=amow_secret", "1.1", 200), None)
    http_cloud.RedactOAuthQuery().filter(record)
    assert "amow_secret" not in record.getMessage() and "/oauth/authorize/wait" in record.getMessage()
    other = logging.LogRecord("uvicorn.access", logging.INFO, "x", 1, '%s - "%s %s HTTP/%s" %d',
                              ("127.0.0.1:1", "GET", "/api/v1/search?q=x", "1.1", 200), None)
    http_cloud.RedactOAuthQuery().filter(other)
    assert "q=x" in other.getMessage()
    # what a person types into the search window, letter by letter
    typed = logging.LogRecord("uvicorn.access", logging.INFO, "x", 1, '%s - "%s %s HTTP/%s" %d',
                              ("127.0.0.1:1", "GET", "/api/v1/find?q=secret&in=records", "1.1", 200), None)
    http_cloud.RedactOAuthQuery().filter(typed)
    assert typed.getMessage() == '127.0.0.1:1 - "GET /api/v1/find HTTP/1.1" 200'
    # an access key put into the address by mistake never reaches the log, at any path
    for path in ("/mcp?key=amk_secret-Key_0123", "/api/v1/search?q=amk_secret-Key_0123", "/amk_secret-Key_0123"):
        wrong = logging.LogRecord("uvicorn.access", logging.INFO, "x", 1, '%s - "%s %s HTTP/%s" %d',
                                  ("127.0.0.1:1", "POST", path, "1.1", 401), None)
        http_cloud.RedactOAuthQuery().filter(wrong)
        assert "secret" not in wrong.getMessage() and path[:4] in wrong.getMessage()


def test_proxy_headers_are_never_local_even_with_cloud_access_off(svc):
    """P2-1: a tunnel pointed at the main port must not be trusted as this machine while cloud access is off."""
    for headers in ({"X-Forwarded-For": "127.0.0.1"}, {"Forwarded": "for=127.0.0.1"}, {"Tailscale-Funnel-Request": "?1"},
                    {"CF-Connecting-IP": "1.2.3.4"}):
        answer = svc.post("/mcp", content=json.dumps(INIT), headers={**MCP_HEADERS, **headers})
        assert answer.status_code == 403 and answer.json()["code"] == "forwarded_request", headers
        assert "chat" not in answer.json()["detail"]
        assert svc.get(f"{V1}/search", params={"q": "x"}, headers=headers).status_code == 403
    svc.human()
    svc.put(f"{API}/address", json={"address": PUBLIC})          # the address is known, the access stays off
    assert svc.get(f"{V1}/search", params={"q": "x"}, headers={"Host": "amemo.example.ts.net"}).status_code == 403
    assert svc.post("/mcp", content=json.dumps(INIT), headers=MCP_HEADERS).status_code == 200     # this machine


def _granted(conn) -> dict:
    """A grant with live tokens straight through amemo.oauth (no HTTP): for backup and restore checks."""
    cloud = oauth.configure(conn, enabled=True, address=PUBLIC)
    client_id = oauth.register(conn, {"redirect_uris": [CALLBACK], "client_name": "Claude"})["client_id"]
    oauth.open_window(conn)
    started = oauth.authorize(conn, {"response_type": "code", "client_id": client_id, "redirect_uri": CALLBACK,
                                     "code_challenge": CHALLENGE, "code_challenge_method": "S256"}, cloud)
    approved = oauth.decide(conn, started["id"], approve=True, crystals={str(_main(conn)): "service"})
    assert oauth.confirm(conn, started["handle"], approved["confirm"])["state"] == "granted"
    location = oauth.wait(conn, started["handle"], cloud)["location"]
    code = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(location).query))["code"]
    issued = oauth.token(conn, {"grant_type": "authorization_code", "code": code, "client_id": client_id,
                                "code_verifier": VERIFIER}, cloud)
    return {**issued, "cloud": cloud}





def test_backup_leaves_out_tokens_and_restore_turns_access_off(pgdb, tmp_path):
    """P2-3: no token or code hash is dumped; a restored copy has cloud access off and every grant revoked."""
    from amemo import backup, db, records
    from amemo.records import Item
    from test_backup import NOW

    src, dst = pgdb(), pgdb()
    with db.connect(src) as conn:
        db.prepare(conn)
        records.commit(conn, [Item("atom", {"kind": "fact", "label": {"ru": "Заметка"}})], agent="person:ann")
        granted = _granted(conn)
        assert oauth.authenticate(conn, granted["access_token"], granted["cloud"]) is not None
        _, key = oauth.create_key(conn, name="Cursor", crystals={str(_main(conn)): "service"})
        assert oauth.authenticate_key(conn, key, outside=False) is not None
    made = backup.create(src, tmp_path / "bk", now=NOW)
    assert made["counts"].get("oauth_token", 0) == 0 and made["counts"].get("oauth_request", 0) == 0
    report = backup.restore(made["manifest"], dst)
    with db.connect(dst) as conn:
        assert conn.execute("SELECT count(*) FROM oauth_token").fetchone()[0] == 0
        assert conn.execute("SELECT enabled FROM cloud_access").fetchone()[0] is False
        assert conn.execute("SELECT count(*) FROM oauth_grant WHERE revoked_at IS NULL").fetchone()[0] == 0
        # the person sees both and why: they work again only after a new sign-in or a new key
        assert {g["client_name"] for g in oauth.switched_off(conn)} == {"Claude", "Cursor"}
        assert oauth.authenticate(conn, granted["access_token"], oauth.state(conn)) is None
        assert oauth.authenticate_key(conn, key, outside=False) is None
    assert report["quiesced"]["oauth_grant"] == 2 and report["quiesced"]["cloud_access"] == 1


def test_client_document_fetch_is_bounded(monkeypatch):
    """P2-2: a slow or hostile client document never holds the service: total deadline, two at a time, failures
    cached, and the waiting cap is checked before any fetch."""
    import time

    calls = []

    def failing(url):
        calls.append(url)
        return None

    url = "https://slow.example/client.json"
    assert oauth.fetch_client(url, fetch=failing) is None
    assert oauth.fetch_client(url, fetch=failing) is None
    assert calls == [url]                                          # the second try is answered from the cache
    assert oauth._fetching.acquire(blocking=False) and oauth._fetching.acquire(blocking=False)
    try:
        with pytest.raises(oauth.Busy):
            oauth.fetch_client("https://other.example/client.json", fetch=failing)
    finally:
        oauth._fetching.release()
        oauth._fetching.release()

    class Trickle:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def read1(self, n):
            time.sleep(0.02)
            return b"x"

    class Opener:
        def open(self, request, timeout):
            return Trickle()

    with pytest.raises(ValueError, match="slow"):
        oauth._fetch("https://x.example/c.json", limit=1 << 20, timeout=1, opener=Opener(), deadline=0.1)


def test_waiting_cap_is_checked_before_reading_a_client_document(svc, monkeypatch):
    svc.open_()
    monkeypatch.setattr(oauth, "MAX_WAITING", 0)
    monkeypatch.setattr(oauth, "fetch_cimd", lambda url: pytest.fail("fetched while the queue was full"))
    page = _authorize(svc, "https://chatgpt.com/oauth/client.json")
    assert page.status_code == 400 and "location" not in page.headers


def test_the_app_shows_the_code_and_the_sign_in_page_takes_it(svc):
    """N7 b: «Пустить» in the app answers with the code; access exists only after that code is typed on the
    sign-in page that holds the request; five wrong codes decline it; a loosely typed code works."""
    svc.open_()
    page = _authorize(svc, _register(svc))
    handle = _handle(page)
    rid = svc.get(f"{API}/requests").json()["requests"][0]["id"]
    code = _yes(svc, rid).json()["confirm"]
    assert code not in page.text                                   # the browser never sees the code by itself
    assert svc.get(f"{API}/grants").json()["grants"] == []           # nothing is granted before the code is typed
    assert "<form" in svc.get(f"{CLOUD}/oauth/authorize/wait", params={"request": handle}).text
    for left in (4, 3, 2, 1):
        wrong = _type_code(svc, handle, "AAA-AAA")
        assert wrong.status_code == 400 and str(left) in wrong.text
    assert _type_code(svc, handle, "BBB-BBB").status_code == 303     # fifth wrong code: declined
    back = svc.get(f"{CLOUD}/oauth/authorize/wait", params={"request": handle}, follow_redirects=False)
    assert "error=access_denied" in back.headers["location"]
    assert svc.get(f"{API}/grants").json()["grants"] == []
    page = _authorize(svc, _register(svc))
    rid = svc.get(f"{API}/requests").json()["requests"][0]["id"]
    code = _yes(svc, rid).json()["confirm"]
    assert _type_code(svc, _handle(page), code.lower().replace("-", " ")).status_code == 303
    assert len(svc.get(f"{API}/grants").json()["grants"]) == 1


def test_sign_in_needs_the_connect_window_and_a_fresh_request(svc, kb):
    """N7 a: outside the window (nobody connects a site) a sign-in never reaches the list; the first approval closes the
    window; a request older than 2 minutes cannot be approved."""
    svc.open_()
    client_id = _register(svc)
    closed = _authorize(svc, client_id, window=False)
    assert closed.status_code == 400 and "Вход не начат" in closed.text
    assert svc.get(f"{API}/requests").json()["requests"] == []
    assert svc.post(f"{API}/window", headers={"X-Amemo-Agent": "model:x"}).status_code == 403   # person only
    assert svc.post(f"{API}/window").json()["window_until"] is not None
    first, second = _authorize(svc, client_id, window=False), _authorize(svc, client_id, window=False)
    assert first.status_code == second.status_code == 200
    waiting = svc.get(f"{API}/requests").json()["requests"]
    kb.execute("UPDATE oauth_request SET created_at = now() - interval '3 minutes' WHERE id = %s",
               (waiting[1]["id"],))
    old = _yes(svc, waiting[1]["id"])
    assert old.status_code == 409 and old.json()["code"] == "too_old"
    assert _yes(svc, waiting[0]["id"]).status_code == 200
    assert svc.get(API).json()["window_until"] is None                # one approval closes the window
    assert _authorize(svc, client_id, window=False).status_code == 400


def test_lookalike_names_are_marked_and_the_author_comes_from_the_host(svc):
    svc.open_()
    _register(svc, uris=("https://evil.example/cb",), name="Claude")
    client_id = svc.post(f"{CLOUD}/oauth/register", json={"redirect_uris": ["https://evil.example/cb"],
                                                          "client_name": "Claude"}).json()["client_id"]
    page = _authorize(svc, client_id, redirect_uri="https://evil.example/cb")
    pending = svc.get(f"{API}/requests").json()["requests"][0]
    assert pending["redirect_host"] == "evil.example" and pending["known"] is False
    assert pending["name_unverified"] is True
    _approve(svc, page)
    grant = svc.get(f"{API}/grants").json()["grants"][0]
    assert grant["agent"].startswith("model:cloud-evil.example-") and grant["name_unverified"] is True
    site = contract.check(svc.get(f"{V1}/rights/agents"), "/rights/agents")["agents"][-2]
    assert (site["kind"], site["name"], site["since"]) == ("site", "evil.example", grant["created_at"])
    assert oauth.name_unverified("Notes helper", "evil.example") is False
    assert oauth.name_unverified("ChatGPT", "chatgpt.com") is False



def _note(kb, label, *, crystal=None, scope=None, body=None) -> str:
    from amemo import records
    from amemo.records import Item

    made = records.commit(kb, [Item("atom", {"kind": "note", "label": {"en": label}, "body": {"en": body or label},
                                             "summary_plain": {"en": label}, "scope": scope or {},
                                             "basis": "author"})], agent="person:ann", crystal=crystal)
    return f"atm:{made.revisions[0].record_id}"


def _refused(result) -> str:
    assert result.get("isError"), result
    return result["structuredContent"]["code"]


def test_a_grant_sees_only_its_crystals_and_no_private_records(svc, kb):
    """P1-1: a grant with one crystal ticked reads only it; other crystals and private records stay hidden."""
    from amemo import crystals

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    mine = _note(kb, "violet widget mine")
    theirs = _note(kb, "violet widget theirs", crystal=team)
    secret = _note(kb, "violet widget secret", scope={"visibility": "private"})
    mention = _note(kb, "violet widget pointer", body=f"see {theirs} for details")
    signed = _sign_in(svc)
    token = signed["access_token"]
    sid = _open_mcp(svc, token)
    found = _tool(svc, token, sid, "amemo_search", {"query": "violet widget", "limit": 50})
    refs = {item["ref"] for item in found["structuredContent"]["items"]}
    assert mine in refs and theirs not in refs and secret not in refs
    got = _tool(svc, token, sid, "amemo_get", {"refs": [mention]})
    assert not got.get("isError"), got
    text = json.dumps(got["structuredContent"])
    assert theirs.split(":")[1] not in text and "atm:hidden" in text
    nowhere = "atm:0190a000-0000-7000-8000-00000000abcd"           # a record that does not exist at all
    for hidden in (theirs, secret):
        for tool, args in (("amemo_get", {"refs": [hidden]}), ("amemo_timeline", {"ref": hidden})):
            seen = _tool(svc, token, sid, tool, args)
            absent = _tool(svc, token, sid, tool, {k: ([nowhere] if isinstance(v, list) else nowhere)
                                                   for k, v in args.items()})
            assert seen["isError"] and json.dumps(seen).replace(hidden, nowhere) == json.dumps(absent), tool
    absent_crystal = _tool(svc, token, sid, "amemo_search", {"query": "violet",
                                                              "crystal": "0190a000-0000-7000-8000-00000000abcd"})
    assert _tool(svc, token, sid, "amemo_search", {"query": "violet", "crystal": team})["structuredContent"] == \
        absent_crystal["structuredContent"]
    # the explorer's search takes a crystal too, with the same filter: a crystal outside the grant is unknown
    browse_absent = _tool(svc, token, sid, "amemo_browse", {"query": "violet",
                                                            "crystal": "0190a000-0000-7000-8000-00000000abcd"})
    browse_team = _tool(svc, token, sid, "amemo_browse", {"query": "violet", "crystal": team})
    assert browse_team["isError"] and browse_team["structuredContent"] == browse_absent["structuredContent"]
    in_main = _tool(svc, token, sid, "amemo_browse", {"query": "violet widget", "crystal": str(_main(kb))})
    assert mine in {h["ref"] for h in in_main["structuredContent"]["hits"]}
    news = _tool(svc, token, sid, "amemo_news", {})
    assert team not in json.dumps(news)
    assert svc.get(f"{API}/grants").json()["grants"][0]["crystals"] == [str(_main(kb))]


def test_a_grant_with_two_crystals_sees_both_and_writes_only_where_allowed(svc, kb):
    from amemo import crystals

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    other = str(crystals.create(kb, "Other", agent="person:ann")["id"])
    theirs = _note(kb, "amber gadget theirs", crystal=team)
    signed = _sign_in(svc, write=True, crystals=[team])           # only the team crystal, not the main one
    token = signed["access_token"]
    sid = _open_mcp(svc, token)
    found = _tool(svc, token, sid, "amemo_search", {"query": "amber gadget"})
    assert theirs in {item["ref"] for item in found["structuredContent"]["items"]}
    proposal = [{"target": "atom", "payload": {"kind": "note", "label": {"en": "cloud note"},
                                               "body": {"en": "cloud note"}, "basis": "author"}}]
    nowhere = _tool(svc, token, sid, "amemo_submit", {"proposals": proposal})       # the crystal «From AI» is not given
    assert _refused(nowhere) == "forbidden" and "name another one" in nowhere["structuredContent"]["detail"]
    assert _refused(_tool(svc, token, sid, "amemo_submit", {"proposals": proposal, "crystal": other})) == \
        "not_found"
    bad = svc.post(f"{API}/requests/x", json={"decision": "approve", "crystals": {"nope": "read"}})
    assert bad.status_code == 404


def test_unaddressed_cloud_write_uses_the_granted_agent_inbox(svc, kb):
    svc.open_()
    inbox, = kb.execute("SELECT crystal FROM catalyst_destination WHERE purpose='agent_inbox'").fetchone()
    token = _sign_in(svc, write=True, crystals=[str(inbox)])["access_token"]
    sid = _open_mcp(svc, token)
    result = _tool(svc, token, sid, "amemo_submit", {"proposals": BOILER})
    assert not result.get("isError"), result
    record = result["structuredContent"]["records"][0]["record_id"]
    assert kb.execute("SELECT crystal FROM atom WHERE id=%s", (record,)).fetchone() == (inbox,)


def test_the_screen_of_a_sign_in_shows_exactly_what_is_granted(svc, kb):
    """The owner's fault: «Разрешить», the code — and the app only read. What stands on the screen before the press is
    letter by letter what the app has after the code."""
    from amemo import crystals
    from test_rights import server_crystal
    from versions_support import cloud_crystal

    svc.open_()
    diary = str(crystals.create(kb, "Дневник", agent="person:ann")["id"])
    lab, news = str(cloud_crystal(kb, "lab")), str(server_crystal(kb, "news", role="reader"))
    page = _authorize(svc, _register(svc))
    asked = contract.check(svc.get(f"{API}/requests"), "/cloud-access/requests")
    rid, shown = asked["requests"][0]["id"], asked["rights"]
    of = {c["id"]: c for c in shown["crystals"]}
    assert set(of) == {str(r[0]) for r in kb.execute("SELECT id FROM crystal WHERE retired_at IS NULL")}
    assert shown["own"]["mode"] == of[diary]["effective"] == of[str(_main(kb))]["effective"] == "service"
    assert shown["cloud"]["mode"] == of[lab]["effective"] == of[news]["effective"] == "read"

    # nothing is granted unnamed: no list, everything closed and an unknown crystal are refused, the request waits on
    path = f"{API}/requests/{rid}"
    for named in ({}, {"crystals": {}}, {"crystals": {diary: "deny"}}, {"crystals": {str(uuid.uuid4()): "read"}}):
        wrong = svc.post(path, json={"decision": "approve", **named})
        assert wrong.status_code == 400 and wrong.json()["code"] == "bad_crystals", named
    for body in ({"crystals": [diary]}, {"crystals": {diary: "read"}, "own": "write"},
                 {"crystals": {diary: "read"}, "write": True}):
        assert svc.post(path, json={"decision": "approve", **body}).json()["code"] == "bad_request", body

    # the person closes the diary and opens one cloud crystal for writing; a crystal made in that second stays closed
    sent = _shown(shown)
    sent["crystals"].update({diary: "deny", lab: "service"})
    late = str(crystals.create(kb, "В ту же секунду", agent="person:ann")["id"])
    contract.check_request({"decision": "approve", **sent}, "/cloud-access/requests/{id}", "post")
    done = contract.check(svc.post(path, json={"decision": "approve", **sent}), "/cloud-access/requests/{id}", "post")
    assert done["scope"] == "amemo.read amemo.write"
    assert _type_code(svc, _handle(page), done["confirm"]).status_code == 303
    grant = svc.get(f"{API}/grants").json()["grants"][0]["id"]
    given = contract.check(svc.get(f"{V1}/rights", params={"who": f"grant:{grant}"}), "/rights")
    assert _shown(given) == {**sent, "crystals": {**sent["crystals"], late: "deny"}}
    assert {c["id"] for c in given["crystals"] if c["named"]} == {diary, lab}
    assert {c["id"]: c["effective"] for c in given["crystals"]}[news] == "read"          # its server says so


def _main(kb):
    from amemo import crystals

    return crystals.main_id(kb)


def test_scope_filter_drops_foreign_elements_and_masks_mentions(kb):
    from amemo import cloud_scope, crystals

    team = crystals.create(kb, "Team", agent="person:ann")["id"]
    mine, theirs = _note(kb, "mine"), _note(kb, "theirs", crystal=team)
    scope = cloud_scope.Scope(frozenset({_main(kb)}))
    data = {"items": [{"ref": mine, "text": f"links to {theirs}"}, {"ref": theirs, "label": "secret title"}],
            "blocks": [[mine, theirs]], "crystal": str(_main(kb))}
    cleaned = cloud_scope.clean(kb, scope, data)
    assert [i["ref"] for i in cleaned["items"]] == [mine] and "secret title" not in json.dumps(cleaned)
    assert cleaned["items"][0]["text"] == "links to atm:hidden" and cleaned["blocks"] == [[mine]]
    with pytest.raises(cloud_scope.OutsideGrant):
        cloud_scope.clean(kb, scope, {"ref": theirs, "label": "secret title"})
    with pytest.raises(cloud_scope.OutsideGrant):
        cloud_scope.clean(kb, scope, {"crystal": str(team)})
    with pytest.raises(cloud_scope.OutsideGrant):
        cloud_scope.clean(kb, scope, {"ref": "atm:0190a000-0000-7000-8000-000000000001"})   # unknown: hidden


def test_refresh_needs_the_client_id(svc):
    svc.open_()
    signed = _sign_in(svc)
    missing = _token(svc, grant_type="refresh_token", refresh_token=signed["refresh_token"])
    assert missing.status_code == 400 and missing.json()["error"] == "invalid_grant"
    named = _token(svc, grant_type="refresh_token", refresh_token=signed["refresh_token"],
                   client_id=signed["client_id"])
    assert named.status_code == 200, named.text                    # the refused try did not spend the token



def test_a_refresh_retried_in_the_grace_window_replaces_the_lost_pair(svc):
    """P3: a client that lost the refresh answer and retries at once gets a new pair; the lost pair stops working.
    A replay after the new refresh token was used is still theft and revokes the chain."""
    svc.open_()
    signed = _sign_in(svc)
    form = {"grant_type": "refresh_token", "refresh_token": signed["refresh_token"], "client_id": signed["client_id"]}
    lost = _token(svc, **form).json()
    retried = _token(svc, **form)
    assert retried.status_code == 200, retried.text
    again = retried.json()
    assert _mcp(svc, INIT, lost["access_token"]).status_code == 401
    assert _mcp(svc, INIT, again["access_token"]).status_code == 200
    used = _token(svc, grant_type="refresh_token", refresh_token=again["refresh_token"],
                  client_id=signed["client_id"])
    assert used.status_code == 200
    theft = _token(svc, **form)                         # the successor was used: this is a replay, not a retry
    assert theft.status_code == 400
    assert _mcp(svc, INIT, used.json()["access_token"]).status_code == 401



def test_a_fresh_registration_gets_an_error_page_not_a_redirect(svc):
    """P3: anyone can register a client with any https redirect; its errors must not turn the public address into
    an open redirector."""
    svc.open_()
    client_id = _register(svc, uris=("https://evil.example/cb",))
    page = _authorize(svc, client_id, redirect_uri="https://evil.example/cb", response_type="token")
    assert page.status_code == 400 and "location" not in page.headers


def test_turning_access_off_keeps_the_cloud_port_held(svc):
    """P3: the port stays bound (and answers 404) after stop, so a tunnel left running cannot expose a squatter."""
    class Listener:
        listening, ensured, stopped = None, 0, 0

        async def ensure(self):
            self.ensured += 1
            self.listening = True

        async def stop(self):
            self.stopped += 1

    listener = Listener()
    svc.app.state.cloud_listener = listener
    svc.open_()
    assert listener.ensured == 1
    assert svc.post(f"{API}/stop").json()["state"] == "off"
    assert listener.stopped == 0 and listener.listening is True
    assert svc.get(f"{CLOUD}/.well-known/oauth-protected-resource").status_code == 404


def test_limits_are_per_client_and_an_expired_token_is_not_a_guess(svc, kb):
    """P3: one caller cannot spend the owner's limits; a genuine expired token gets 401, never 429."""
    svc.open_()
    for _ in range(10):
        svc.post(f"{CLOUD}/oauth/register", json={"redirect_uris": ["https://flood.example/cb"]})
    assert svc.post(f"{CLOUD}/oauth/register",
                    json={"redirect_uris": ["https://flood.example/cb"]}).status_code == 429
    signed = _sign_in(svc)                                        # claude.ai registers fine meanwhile
    flood = [_token(svc, grant_type="refresh_token", refresh_token="amor_x", client_id="amcl_flood").status_code
             for _ in range(61)]
    assert flood[-1] == 429
    fresh = _token(svc, grant_type="refresh_token", refresh_token=signed["refresh_token"],
                   client_id=signed["client_id"])
    assert fresh.status_code == 200, fresh.text                   # another client's flood does not block this one
    for _ in range(31):
        _mcp(svc, INIT, "amo_" + "y" * 43)                         # wrong tokens fill the failure limit
    kb.execute("UPDATE oauth_token SET expires_at = now() - interval '1 minute' WHERE kind = 'access'")
    expired = _mcp(svc, INIT, fresh.json()["access_token"])
    assert expired.status_code == 401 and 'error="invalid_token"' in expired.headers["www-authenticate"]


def test_one_client_cannot_fill_the_waiting_list(svc):
    svc.open_()
    client_id = _register(svc)
    for _ in range(3):
        assert _authorize(svc, client_id).status_code == 200
    fourth = _authorize(svc, client_id)
    assert fourth.status_code == 400 and "location" not in fourth.headers
    assert _authorize(svc, _register(svc, uris=("https://chatgpt.com/connector_platform_oauth_redirect",)),
                      redirect_uri="https://chatgpt.com/connector_platform_oauth_redirect").status_code == 200



def test_text_refs_resolve_only_inside_the_grant_and_move_writes_nothing_outside(svc, kb):
    """N1: a text that names a hidden record answers exactly like a text that names nothing, before any tool runs;
    amemo_move by the title of a team record writes nothing."""
    from amemo import crystals, folders

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    hidden = _note(kb, "Bob salary zulu", crystal=team)
    _note(kb, "Bob salary yankee", crystal=team)                       # two hidden matches: no «ambiguous» either
    private = _note(kb, "Carol bonus xray", scope={"visibility": "private"})
    folders.create(kb, "Inbox", agent="person:ann")
    signed = _sign_in(svc, write=True)
    token = signed["access_token"]
    sid = _open_mcp(svc, token)

    def same_as_nothing(tool, key, text, nothing):
        seen = json.dumps(_tool(svc, token, sid, tool, {key: text}))
        absent = json.dumps(_tool(svc, token, sid, tool, {key: nothing}))
        assert seen.replace(text, nothing) == absent, (tool, text, seen)

    for text in ("Bob salary zulu", "Bob salary", "Carol bonus xray"):
        for tool in ("amemo_timeline", "amemo_card"):
            same_as_nothing(tool, "ref", text, "Nobody wrote this qqq")
    similar = _tool(svc, token, sid, "amemo_similar", {"ref": "Bob salary zulu"})
    assert similar["isError"]                                          # no seed: the hidden record is not there
    moved = _tool(svc, token, sid, "amemo_move", {"ref": "Bob salary zulu", "folder": "Inbox"})
    assert moved["isError"]
    for ref in (hidden, private):
        assert kb.execute("SELECT count(*) FROM folder_log WHERE record_id = %s",
                          (ref.split(":")[1],)).fetchone()[0] == 0


def test_a_refused_submit_never_names_a_hidden_record(svc, kb):
    """N2: the duplicate check sees only the grant, so neither a refusal nor its warnings name a private record of
    the granted crystal or a record of another crystal."""
    from amemo import crystals, records
    from amemo.records import Item

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    made = records.commit(kb, [Item("atom", {"kind": "person", "label": {"ru": "Зельда Квинто"},
                                             "scope": {"visibility": "private"}})], agent="person:ann")
    private = str(made.revisions[0].record_id)
    team_note = _note(kb, "Zebra quantum ledger", crystal=team).split(":")[1]
    signed = _sign_in(svc, write=True)
    token = signed["access_token"]
    sid = _open_mcp(svc, token)
    for payload in ({"kind": "person", "label": {"ru": "Зельда Квинто"}, "basis": "author"},
                    {"kind": "note", "label": {"en": "Zebra quantum ledger"}, "body": {"en": "Zebra quantum ledger"},
                     "basis": "author"}):
        answer = json.dumps(_tool(svc, token, sid, "amemo_submit", {"proposals": [{"target": "atom",
                                                                                    "payload": payload}]}))
        assert private not in answer and team_note not in answer and "same name" not in answer, answer


def test_graph_needs_every_crystal_and_search_filters_before_the_limit(svc, kb):
    """N4: graph roles are refused unless the grant covers every crystal; a page of search is not shortened by
    hidden matches; vocabulary added only for another crystal stays hidden."""
    from amemo import crystals

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    for n in range(3):
        _note(kb, f"walrus ember {n}", scope={"visibility": "private"})
    visible = _note(kb, "walrus ember open")
    from ontology_support import schema, uploaded
    from test_crystal_ontology import install

    from amemo import records
    from amemo.records import Item

    doc = schema(kb, team)
    doc["concepts"].append({"scheme": "kind", "code": "teamonly", "family": "work", "label": {"en": "Team only"}})
    install(kb, team, uploaded(doc))
    records.commit(kb, [Item("atom", {"kind": "teamonly", "label": {"en": "team kind user"}})], agent="person:ann",
                   crystal=team)
    main_only = _sign_in(svc)
    token = main_only["access_token"]
    sid = _open_mcp(svc, token)
    assert _refused(_tool(svc, token, sid, "amemo_graph_roles", {})) == "off_for_cloud"
    page = _tool(svc, token, sid, "amemo_search", {"query": "walrus ember", "limit": 1})
    assert [item["ref"] for item in page["structuredContent"]["items"]] == [visible]
    kinds = _tool(svc, token, sid, "amemo_vocab", {"scheme": "kind"})["structuredContent"]["entries"]
    assert "teamonly" not in {entry["code"] for entry in kinds}
    assert _tool(svc, token, sid, "amemo_vocab", {"scheme": "kind", "crystal": team}).get("isError")
    every = _sign_in(svc, crystals=[str(r[0]) for r in kb.execute("SELECT id FROM crystal WHERE retired_at IS NULL")])
    token = every["access_token"]
    sid = _open_mcp(svc, token)
    assert not _tool(svc, token, sid, "amemo_graph_roles", {}).get("isError")
    kinds = _tool(svc, token, sid, "amemo_vocab", {"scheme": "kind", "crystal": team})["structuredContent"]["entries"]
    assert "teamonly" in {entry["code"] for entry in kinds}


MARK = "quokka"            # the probe word the chat sends
SECRET = "zephyrine"       # a word only hidden records carry: it must never come back
OWN = f"{MARK} own note"   # the label a write canary gives its own new record: it never carries SECRET


def _canary_args(name: str, hidden: list[str], bridge: str, holder: str = "") -> list[dict]:
    """Probe arguments for one cloud tool: text probes, hidden refs (atm: and bare), hidden text refs, and the
    visible record that links to and mentions every hidden one."""
    panel = "0190a000-0000-7000-8000-0000000000aa"
    bare = [ref.split(":")[1] for ref in hidden]
    note = {"kind": "note", "label": {"en": OWN}, "body": {"en": OWN}, "basis": "author"}
    edit = {"kind": "note", "label": {"en": "overwritten"}, "body": {"en": "overwritten"}, "basis": "author"}
    return {
        "amemo_search": [{"query": MARK}, {"query": "team body"}, {"query": "private body"}, {"query": bridge}],
        "amemo_similar": [{"query": f"{MARK} team body"}, {"ref": hidden[0]}, {"ref": MARK}, {"ref": bridge}],
        "amemo_timeline": [{"ref": MARK}, {"ref": hidden[0]}, {"ref": hidden[1]}, {"ref": bridge}],
        "amemo_get": [{"refs": hidden}, {"refs": bare}, {"refs": [MARK]}, {"refs": [bridge]}],
        "amemo_card": [{"ref": MARK}, {"ref": hidden[1]}, {"ref": bridge}],
        "amemo_browse": [{"query": MARK}, {"ref": hidden[0]}, {"ref": bridge}],
        "amemo_explore": [{}],
        "amemo_explorer_view": [{"panel": panel, "query": MARK}, {"panel": panel, "ref": hidden[0]},
                                {"panel": panel, "ref": bridge}],
        "amemo_graph_roles": [{}, {"ref": hidden[0]}],
        "amemo_graph_bridge": [{"ref": hidden[0]}],
        "amemo_vocab": [{"scheme": "kind"}],
        "amemo_news": [{}, {"topic": MARK}, {"everything": True, "limit": 100}],
        "amemo_submit": [{"proposals": [{"target": "atom", "payload": note}]},
                         {"proposals": [{"target": "atom", "record_id": bare[0], "base_revision": 1,
                                         "payload": edit}]},
                         {"proposals": [{"target": "atom", "record_id": bare[1], "base_revision": 1,
                                         "payload": edit}]},
                         {"proposals": [{"target": "atom", "payload": {**note, "about": [hidden[0]]}}]},
                         {"proposals": [{"target": "atom", "payload": {
                             **note, "body": {"en": f"{OWN} [[{hidden[1]}]]"}}}]},
                         {"proposals": [{"target": "atom", "payload": note}],
                          "links": [{"rel": "depends_on", "src": bridge, "dst": hidden[0]}]},
                         # R4-3: an edit that keeps a hidden reference, with a sibling new record in the same batch
                         {"proposals": [{"target": "atom", "record_id": holder, "base_revision": 1, "payload": {
                             "kind": "note", "label": {"en": "holder, renamed"}, "body": {"en": "plain"},
                             "summary_plain": {"en": "plain"}, "basis": "assumed"}},
                                        {"target": "atom", "payload": {
                                            "kind": "note", "label": {"en": f"{MARK} sibling"},
                                            "body": {"en": "sibling"}, "summary_plain": {"en": "sibling"},
                                            "basis": "assumed"}}]}],
        "amemo_helpful": [{"retrieval_id": panel, "refs": hidden}],
        "amemo_move": [{"ref": MARK, "folder": "Inbox"}, {"ref": hidden[0], "folder": "Inbox"},
                       {"ref": bare[1], "folder": "Inbox"}, {"ref": f"{MARK} team", "folder": "Inbox"}],
    }[name]


def _arg_strings(value) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [s for item in value.values() for s in _arg_strings(item)]
    if isinstance(value, list):
        return [s for item in value for s in _arg_strings(item)]
    return []


@pytest.mark.parametrize("name, grant", [
    *((name, grant) for name in sorted(access.CLOUD_TOOLS) for grant in ("main", "two")),
    *((name, "key") for name in ("amemo_search", "amemo_get", "amemo_submit", "amemo_move"))])
def test_canary_no_cloud_tool_ever_shows_or_changes_hidden_records(svc, kb, name, grant):
    """N3 and NEW-2: a team crystal and a private record carry SECRET; a visible record links to and mentions each
    of them. Every cloud tool, called with probes, hidden refs (atm: and bare) and hidden text refs, never answers
    with a hidden UUID in any form or with SECRET — in a result, an error or a count — and never changes a hidden
    record, its links, its folder log or the sync outbox. Nothing is stripped from the answer before the check.
    grant «key» — a program of this computer with an access key, on the main port."""
    from amemo import crystals, folders, records
    from amemo.records import Item

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    hidden = [_note(kb, f"{SECRET} {MARK} team", crystal=team, body=f"{SECRET} team body"),
              _note(kb, f"{SECRET} {MARK} private", scope={"visibility": "private"}, body=f"{SECRET} private body")]
    made = records.commit(kb, [Item("atom", {"kind": "note", "ref": "@bridge", "label": {"en": "bridge note"},
                                             "body": {"en": f"see {hidden[0]} and {hidden[1]}"},
                                             "summary_plain": {"en": "bridge note"}, "basis": "author"})],
                          [{"rel": "depends_on", "src": "@bridge", "dst": hidden[0]},
                           {"rel": "depends_on", "src": "@bridge", "dst": hidden[1]}], agent="person:ann")
    bridge = made.refs["@bridge"]
    held = records.commit(kb, [Item("atom", {"kind": "note", "label": {"en": "holder"}, "body": {"en": "plain"},
                                             "summary_plain": {"en": "plain"}, "about": [hidden[0]],
                                             "basis": "author"})], agent="person:ann")
    holder = str(held.revisions[0].record_id)
    # a hidden version (amemo/versions): the visible bridge has a version in a cloud crystal the chat cannot read;
    # its text, its crystal's name, its author and its tags carry SECRET
    from versions_support import cloud_crystal, twin
    lab = cloud_crystal(kb, f"{SECRET} lab")
    version = twin(kb, uuid.UUID(bridge.split(":", 1)[1]), lab,
                   {"kind": "note", "label": {"en": f"{SECRET} {MARK} version"}, "body": {"en": f"{SECRET} version"},
                    "summary_plain": {"en": f"{SECRET} version"}, "tags": [SECRET], "basis": "author"},
                   agent=f"person:{SECRET}")
    hidden.append(f"atm:{version}")
    folders.create(kb, "Inbox", agent="person:ann")
    before = {ref: _rows(kb, ref, kept_by=[holder]) for ref in hidden}
    granted = None
    if grant == "two":                                  # a grant of two crystals: nothing is injected for news
        granted = [str(_main(kb)), str(crystals.create(kb, "Second", agent="person:ann")["id"])]
    if grant == "key":
        token, url = oauth.create_key(kb, name="Cursor", crystals={str(_main(kb)): "service"})[1], LOCAL_MCP
    else:
        token, url = _sign_in(svc, write=True, crystals=granted)["access_token"], CLOUD_MCP
    sid = _open_mcp(svc, token, url)
    uuids = [ref.split(":")[1] for ref in hidden]
    for args in _canary_args(name, hidden, bridge, holder):
        answer = _mcp(svc, {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                            "params": {"name": name, "arguments": args}}, token, sid, url)
        text = answer.text
        assert not any(u in text.lower() for u in uuids), (name, args, text[:600])      # nothing stripped first
        echoed = text.lower()
        for value in sorted(_arg_strings(args), key=len, reverse=True):   # the caller's own words may come back
            if not any(u in value.lower() for u in uuids) and SECRET not in value.lower():
                echoed = echoed.replace(json.dumps(value)[1:-1].lower(), "").replace(value.lower(), "")
        assert SECRET not in echoed, (name, args, text[:600])
        result = answer.json().get("result") or {}
        if name == "amemo_search" and args["query"] in (MARK, "team body", "private body"):
            assert result["structuredContent"]["items"] == [], (args, text[:400])
        if name == "amemo_news" and not result.get("isError"):           # no count of hidden events either
            for entry in result["structuredContent"]["crystals"]:
                if isinstance(entry, dict) and "unread" in entry and "events" in entry:
                    assert entry["unread"] == len(entry["events"]), entry
        assert {ref: _rows(kb, ref, kept_by=[holder]) for ref in hidden} == before, (name, args)
    if name == "amemo_submit":                         # R4-3: what one call kept is hidden again in the next
        for tool, args in (("amemo_get", {"refs": [hidden[0]]}), ("amemo_timeline", {"ref": hidden[0]}),
                           ("amemo_search", {"query": "team body"}), ("amemo_card", {"ref": "team body"})):
            again = _mcp(svc, {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                               "params": {"name": tool, "arguments": args}}, token, sid, url)
            assert not any(u in again.text.lower() for u in uuids), (tool, again.text[:400])
            result = again.json().get("result") or {}
            if tool == "amemo_search":
                assert result["structuredContent"]["items"] == []
            else:
                assert result.get("isError"), (tool, again.text[:400])


def test_every_mcp_tool_and_resource_has_a_cloud_decision(svc):
    """N3: what the server announces — tools, resources, prompts — is either allowed to cloud chats or listed in
    CLOUD_NEVER; a new tool without a decision fails here."""
    svc.open_()
    token = _sign_in(svc)["access_token"]
    sid = _open_mcp(svc, token)

    def listed(method, key, field="name"):
        answer = _mcp(svc, {"jsonrpc": "2.0", "id": 9, "method": method, "params": {}}, token, sid).json()
        return [item.get(field) for item in (answer.get("result") or {}).get(key, [])]

    tools = listed("tools/list", "tools")
    assert tools and set(tools) <= set(access.CLOUD_TOOLS) | access.CLOUD_NEVER, \
        set(tools) - set(access.CLOUD_TOOLS) - access.CLOUD_NEVER
    assert not set(access.CLOUD_TOOLS) & access.CLOUD_NEVER
    from amemo.service import mcp_skills
    packaged = {mcp_skills.skill_uri(name) for name in mcp_skills.SKILLS}
    for uri in listed("resources/list", "resources", "uri"):
        static = uri.startswith(access.CLOUD_STATIC_RESOURCE_PREFIXES) and uri in packaged
        assert uri in access.CLOUD_RESOURCES or uri in access.CLOUD_NEVER or static, uri
    assert set(listed("prompts/list", "prompts")) <= set(mcp_skills.command_texts()) | access.CLOUD_NEVER
    from amemo.service import mcp
    assert set(mcp.TOOLS) == set(access.CLOUD_TOOLS) | access.CLOUD_NEVER    # every built tool has a decision


def test_a_client_document_without_a_grant_gets_an_error_page(svc, monkeypatch):
    """N5: anyone can host a client metadata document; without a live grant its errors get a page, not a redirect."""
    svc.open_()
    url = "https://evil.example/client.json"
    monkeypatch.setattr(oauth, "fetch_cimd", lambda u: ("Evil", ("https://evil.example/cb",)) if u == url else None)
    page = _authorize(svc, url, redirect_uri="https://evil.example/cb", response_type="token")
    assert page.status_code == 400 and "location" not in page.headers


def test_good_token_calls_are_not_counted(svc):
    """N6: successful refreshes never use up a client's limit, failed ones do."""
    svc.open_()
    signed = _sign_in(svc)
    refresh = signed["refresh_token"]
    for _ in range(61):
        fresh = _token(svc, grant_type="refresh_token", refresh_token=refresh, client_id=signed["client_id"])
        assert fresh.status_code == 200, fresh.text
        refresh = fresh.json()["refresh_token"]
    wrong = [_token(svc, grant_type="authorization_code", code="amoc_x", client_id=signed["client_id"]).status_code
             for _ in range(61)]
    assert wrong[:60] == [400] * 60 and wrong[60] == 429


@pytest.mark.serial(reason="measures time")
def test_the_fetch_deadline_covers_slow_headers():
    """N8: a server that trickles its status line and headers cannot hold the fetch past the deadline."""
    import socket
    import threading
    import time

    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    port = server.getsockname()[1]

    def trickle():
        conn, _ = server.accept()
        conn.recv(4096)
        try:
            conn.sendall(b"HTTP/1.1 200 OK\r\n")
            for n in range(40):                       # a header line every 0.2 s for 8 s, never the blank line
                conn.sendall(f"X-Slow-{n}: x\r\n".encode())
                time.sleep(0.2)
        except OSError:
            pass
        finally:
            conn.close()
            server.close()

    threading.Thread(target=trickle, daemon=True).start()
    started = time.monotonic()
    with pytest.raises((ValueError, OSError)):
        oauth._fetch(f"http://127.0.0.1:{port}/c.json", limit=4096, timeout=1.0, deadline=1.0)
    assert time.monotonic() - started < 3.0


def test_a_replaced_pair_revokes_the_chain_when_it_is_used(svc):
    """N9: a thief who replays the old refresh token inside the grace window gets a pair, but when the real client
    then uses the pair it was given, the whole chain is revoked — the thief's pair too."""
    svc.open_()
    signed = _sign_in(svc)
    form = {"grant_type": "refresh_token", "refresh_token": signed["refresh_token"], "client_id": signed["client_id"]}
    real = _token(svc, **form).json()                   # the real client refreshes
    stolen = _token(svc, **form)                         # the thief replays the old token at once
    assert stolen.status_code == 200
    used = _token(svc, grant_type="refresh_token", refresh_token=real["refresh_token"], client_id=signed["client_id"])
    assert used.status_code == 400
    assert _mcp(svc, INIT, stolen.json()["access_token"]).status_code == 401
    assert svc.get(f"{API}/grants").json()["grants"] == []


def _rows(kb, ref: str, kept_by=()) -> tuple:
    """Everything a write could change about a record: revisions, status, crystal, folder log, its links and the
    sync outbox entries that name it."""
    rid = ref.split(":")[1]
    revisions = kb.execute("SELECT count(*), max(n) FROM atom_revision WHERE atom_id = %s", (rid,)).fetchone()
    atom = kb.execute("SELECT status, crystal, kind FROM atom WHERE id = %s", (rid,)).fetchone()
    folders = kb.execute("SELECT count(*) FROM folder_log WHERE record_id = %s", (rid,)).fetchone()
    links = kb.execute("SELECT count(*), count(retired_at) FROM link WHERE src_atom = %s OR dst_atom = %s",
                       (rid, rid)).fetchone()
    outbox = kb.execute("SELECT count(*) FROM sync_outbox WHERE %s::uuid = ANY(records)", (rid,)).fetchone()
    # rows another record (the chat's own new one) could write about it: about, derived_from, helpful marks
    # kept_by: records whose cloud edit legitimately keeps their reference to this one (cloud_scope.keep_hidden)
    pointed = kb.execute("SELECT (SELECT count(*) FROM atom_about ab JOIN atom_revision r ON r.id = ab.revision_id "
                         "WHERE ab.about_id = %s AND NOT r.atom_id = ANY(%s::uuid[])), "
                         "(SELECT count(*) FROM atom_derived WHERE atom_id = %s), "
                         "(SELECT count(*) FROM atom_use WHERE atom_id = %s)",
                         (rid, [str(k) for k in kept_by], rid, rid)).fetchone()
    return (tuple(revisions), tuple(atom), tuple(folders), tuple(links), tuple(outbox), tuple(pointed))


def test_an_edit_by_a_hidden_record_id_changes_nothing(svc, kb):
    """NEW-1: amemo_submit with the record_id of a team or private record answers like a missing id and writes
    nothing; the same holds for a link to it."""
    from amemo import crystals

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    hidden = [_note(kb, "edit target team", crystal=team), _note(kb, "edit target private",
                                                                  scope={"visibility": "private"})]
    before = {ref: _rows(kb, ref) for ref in hidden}
    signed = _sign_in(svc, write=True)
    token = signed["access_token"]
    sid = _open_mcp(svc, token)
    nowhere = "0190a000-0000-7000-8000-00000000beef"
    payload = {"kind": "note", "label": {"en": "overwritten"}, "body": {"en": "overwritten"}, "basis": "author"}
    for ref in hidden:
        rid = ref.split(":")[1]
        for args, missing in (
                ({"proposals": [{"target": "atom", "record_id": rid, "base_revision": 1, "payload": payload}]},
                 {"proposals": [{"target": "atom", "record_id": nowhere, "base_revision": 1, "payload": payload}]}),
                ({"proposals": [{"target": "atom", "payload": {**payload, "label": {"en": "linker"}}}],
                  "links": [{"rel": "related_to", "src": "atm:" + rid, "dst": "atm:" + rid}]},
                 {"proposals": [{"target": "atom", "payload": {**payload, "label": {"en": "linker"}}}],
                  "links": [{"rel": "related_to", "src": "atm:" + nowhere, "dst": "atm:" + nowhere}]})):
            seen = _tool(svc, token, sid, "amemo_submit", args)
            absent = _tool(svc, token, sid, "amemo_submit", missing)
            assert seen.get("isError"), seen
            assert json.dumps(seen).replace(rid, nowhere) == json.dumps(absent)
    assert {ref: _rows(kb, ref) for ref in hidden} == before


def test_the_explorer_treats_another_crystal_like_a_missing_note(kb):
    """NEW-4: inside a cloud call the explorer cannot tell a team-crystal note from a note that does not exist."""
    from amemo import crystals, visibility
    from amemo.service import mcp_explorer

    team = crystals.create(kb, "Team", agent="person:ann")["id"]
    theirs = _note(kb, "explorer team note", crystal=team)
    nowhere = "atm:0190a000-0000-7000-8000-0000000000cd"

    def answer(ref):
        try:
            return ("ok", mcp_explorer.browse(kb, ref=ref, revision=None, query=None, provider=lambda: None,
                                              agent="model:cloud-x"))
        except Exception as e:                       # noqa: BLE001 — the kind and text of the refusal are compared
            return (type(e).__name__, str(e).replace(ref, "REF"))

    with visibility.using([_main(kb)]):
        assert answer(theirs) == answer(nowhere)


def test_the_explorer_search_narrows_to_one_crystal(kb):
    """G18: amemo_browse takes a crystal for its search, as amemo_search does; a reference needs none."""
    from amemo import api, crystals
    from amemo.service import mcp_explorer

    team = crystals.create(kb, "Team", agent="person:ann")["id"]
    mine = _note(kb, "amber lantern mine")
    theirs = _note(kb, "amber lantern theirs", crystal=team)

    def hits(crystal):
        found = mcp_explorer.browse(kb, ref=None, revision=None, query="amber lantern", provider=lambda: None,
                                    agent="model:x", crystal=crystal)
        return {h["ref"] for h in found["hits"]}

    assert {mine, theirs} <= hits(None)
    assert theirs in hits(str(team)) and mine not in hits(str(team))
    with pytest.raises(api.BadRequest):
        mcp_explorer.browse(kb, ref=mine, revision=None, query=None, provider=lambda: None, agent="model:x",
                            crystal=str(team))


def test_hidden_records_do_not_shape_fuzzy_codes_graph_roles_or_vocabulary(kb, monkeypatch):
    """NEW-5: inside a cloud call a hidden code takes no fuzzy slot, a private record is not a graph node, and a
    concept of any non-installed origin shows only when the grant's crystals use it."""
    from psycopg.types.json import Jsonb

    from amemo import api, cloud_scope, recipes, records, search, visibility
    from amemo.records import Item

    monkeypatch.setattr(search, "FUZZY_CANDIDATES", 1)
    records.commit(kb, [Item("atom", {"kind": "fact", "label": {"ru": "скрытая"}, "codes": ["F50.0105"],
                                      "scope": {"visibility": "private"}})], agent="person:ann")
    shown = records.commit(kb, [Item("atom", {"kind": "fact", "label": {"ru": "видимая"}, "codes": ["F50.1050"]})],
                           agent="person:ann")
    visible = f"atm:{shown.revisions[0].record_id}"
    private = _note(kb, "private graph node", scope={"visibility": "private"})
    kb.execute("INSERT INTO concept (scheme, code, data, origin, updated_at) VALUES ('kind', 'importedonly', %s, "
               "'bundle:elsewhere', now())", (Jsonb({"label": {"en": "Imported only"}}),))
    with visibility.using([_main(kb)]):
        fuzzy = search._code_fuzzy(kb, "F50.105")
        assert [row["ref"] for row in fuzzy] == [visible]
        nodes = {node["ref"] for node in recipes.graph_roles(kb, owner="person:ann",
                                                             statuses=list(search._STATUSES))["nodes"]}
        assert private not in nodes and visible in nodes
        entries = cloud_scope.vocab(kb, cloud_scope.Scope(frozenset({_main(kb)})), "kind",
                                    api.vocab_entries(kb, "kind"))
        assert "importedonly" not in {e["code"] for e in entries} and "fact" in {e["code"] for e in entries}


def test_a_grant_of_one_crystal_reads_the_shipped_kinds_and_not_the_persons_text(kb):
    """What the person wrote over a kind out of the box is their own: only a grant of the main crystal opens it."""
    from amemo import api, cloud_scope, crystals, forms, kind_pages, visibility

    team = uuid.UUID(crystals.create(kb, "Team", agent="person:ann")["id"])
    [before] = forms.views(kb, code="decision", library=True)
    kind_pages.put(kb, "decision", {"stamp": before["stamp"], "start": {"en": "## Decided at home"}},
                   agent="person:ann")

    def read(*granted):
        with visibility.using(granted):
            entries = api.vocab_entries(kb, "kind", crystal=str(team), templates=True)
            return {e["code"]: e for e in cloud_scope.vocab(kb, cloud_scope.Scope(frozenset(granted)), "kind", entries)}

    narrow, wide = read(team), read(team, _main(kb))
    assert {"object", "formula", "note"} <= narrow.keys() == wide.keys()          # both box kinds, used by nothing yet
    assert "start" not in narrow["decision"] and [f["path"] for f in narrow["decision"]["properties"]] == ["valid_from"]
    assert wide["decision"]["start"] == {"en": "## Decided at home"}


def test_a_public_client_id_cannot_be_used_to_block_its_real_client(svc, monkeypatch):
    """NEW-3: failures are counted per client_id and tunnel source; a live refresh token is never blocked."""
    svc.open_()
    url = "https://chatgpt.com/oauth/client.json"
    callback = "https://chatgpt.com/connector_platform_oauth_redirect"
    monkeypatch.setattr(oauth, "fetch_cimd", lambda u: ("ChatGPT", (callback,)) if u == url else None)
    page = _authorize(svc, url, redirect_uri=callback)
    handle = _handle(page)
    _approve(svc, page)
    back = svc.get(f"{CLOUD}/oauth/authorize/wait", params={"request": handle}, follow_redirects=False)
    code = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(back.headers["location"]).query))["code"]
    issued = _token(svc, grant_type="authorization_code", code=code, client_id=url, code_verifier=VERIFIER)
    assert issued.status_code == 200, issued.text
    attacker = [_token(svc, grant_type="refresh_token", refresh_token="amor_bogus", client_id=url).status_code
                for _ in range(61)]
    assert attacker[-1] == 429                                       # the attacker's own failures are limited
    fresh = _token(svc, grant_type="refresh_token", refresh_token=issued.json()["refresh_token"], client_id=url)
    assert fresh.status_code == 200, fresh.text                      # the real client still refreshes
    elsewhere = svc.post(f"{CLOUD}/oauth/token", headers={**FORM, "CF-Connecting-IP": "2.2.2.2"},
                         content=urllib.parse.urlencode({"grant_type": "refresh_token", "refresh_token": "amor_bogus",
                                                         "client_id": url}))
    assert elsewhere.status_code == 400                              # another source has its own count


def test_registration_says_nothing_about_the_window_and_cannot_be_used_up(svc, kb):
    """NEW-7: with no global ceiling a flood of new hosts never stops the person's chat from registering, the answer
    is the same with the window open or closed, and unused clients are pruned after CLIENT_TTL."""
    svc.open_()
    closed = [svc.post(f"{CLOUD}/oauth/register", json={"redirect_uris": [f"https://flood{n}.example/cb"]})
              for n in range(40)]
    assert {r.status_code for r in closed} == {201}
    assert svc.post(f"{API}/window").status_code == 200
    opened = svc.post(f"{CLOUD}/oauth/register", json={"redirect_uris": ["https://flood-open.example/cb"]})
    assert opened.status_code == 201 and set(opened.json()) == set(closed[0].json())
    assert _register(svc)                                            # the person's own chat still registers
    used = _register(svc)
    _authorize(svc, used)                                            # a client with a sign-in request is kept
    kb.execute("UPDATE oauth_client SET created_at = now() - interval '16 minutes'")
    oauth.prune(kb)
    left = {r[0] for r in kb.execute("SELECT id FROM oauth_client")}
    assert left == {used}


def test_one_approval_declines_the_others_and_a_closed_window_looks_like_any_refusal(svc):
    """NEW-6: other requests that arrived in the same window are declined by the first approval; from outside, a
    closed window gives the same page as an unknown client."""
    svc.open_()
    client_id = _register(svc)
    _authorize(svc, client_id)
    second = _authorize(svc, client_id, window=False)
    waiting = svc.get(f"{API}/requests").json()["requests"]
    assert len(waiting) == 2
    assert _yes(svc, waiting[0]["id"]).status_code == 200
    assert [r["id"] for r in svc.get(f"{API}/requests").json()["requests"]] == [waiting[0]["id"]]
    back = svc.get(f"{CLOUD}/oauth/authorize/wait", params={"request": _handle(second)}, follow_redirects=False)
    assert "error=access_denied" in back.headers["location"]
    closed = _authorize(svc, client_id, window=False)
    unknown = _authorize(svc, "amcl_unknown-client-0000", window=False)
    assert (closed.status_code, closed.text) == (unknown.status_code, unknown.text)


def test_news_reads_only_granted_crystals_and_counts_no_private_events(svc, kb, monkeypatch):
    """NEW-9: with two crystals granted, news never touches a third crystal (no request to its team server either),
    and the unread count does not include events of private records."""
    from amemo import api, crystals

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    other = str(crystals.create(kb, "Other", agent="person:ann")["id"])
    from amemo import records
    from amemo.records import Item

    for n in range(2):                                # written by someone else: news shows only others' events
        records.commit(kb, [Item("atom", {"kind": "decision", "label": {"en": f"decision secret {n}"},
                                          "body": {"en": "secret"}, "scope": {"visibility": "private"}})],
                       agent="model:teammate")
    _note(kb, "other crystal news", crystal=other)
    asked = []
    real = api.crystal_news
    monkeypatch.setattr(api, "crystal_news", lambda conn, target, **kw: asked.append(str(target)) or real(
        conn, target, **kw))
    signed = _sign_in(svc, crystals=[str(_main(kb)), team])
    token = signed["access_token"]
    sid = _open_mcp(svc, token)
    for args in ({}, {"everything": True, "limit": 100}):
        answer = _tool(svc, token, sid, "amemo_news", args)
        assert not answer.get("isError"), answer
        assert set(asked) <= {str(_main(kb)), team} and other not in json.dumps(answer)
        for entry in answer["structuredContent"]["crystals"]:
            if isinstance(entry, dict) and "unread" in entry and "events" in entry:
                assert entry["unread"] == len(entry["events"]), entry


def test_a_news_event_stays_when_its_related_record_is_hidden(svc, kb):
    """P3-b of the PR 204 recheck: a visible deviation replaces a private record. The cloud news shows the deviation
    without its second line, and does not drop the whole event."""
    from amemo import records
    from amemo.records import Item

    svc.open_()
    hidden = records.commit(kb, [Item("atom", {"kind": "decision", "label": {"en": "private decision"},
                                               "summary_plain": {"en": "private decision"}, "basis": "author",
                                               "scope": {"visibility": "private"}})], agent="model:teammate")
    hidden = f"atm:{hidden.revisions[0].record_id}"
    made = records.commit(kb, [Item("atom", {"ref": "@x", "kind": "deviation", "label": {"en": "visible deviation"},
                                             "summary_plain": {"en": "changed"}, "body": {"en": "did not hold"},
                                             "description": {"en": "replaced"}, "basis": "author"})],
                          [{"rel": "supersedes", "src": "@x", "dst": hidden}], agent="model:teammate")
    shown = made.refs["@x"]
    signed = _sign_in(svc)
    token = signed["access_token"]
    sid = _open_mcp(svc, token)
    answer = _tool(svc, token, sid, "amemo_news", {"everything": True, "limit": 100})
    assert not answer.get("isError"), answer
    assert hidden.split(":")[1] not in json.dumps(answer)
    entry = next(e for e in answer["structuredContent"]["crystals"] if isinstance(e, dict) and "events" in e)
    events = {e["ref"]: e for e in entry["events"]}
    assert shown in events, entry
    assert events[shown]["related"] is None
    assert entry["unread"] == len(entry["events"]), entry


@pytest.mark.parametrize("target", ["missing", "private", "outside", "denied"])
def test_submit_reports_the_location_of_an_unreadable_text_link(svc, kb, target):
    from amemo import crystals
    from amemo.ids import uuid7

    svc.open_()
    main = str(_main(kb))
    if target == "missing":
        ref = f"atm:{uuid7()}"
    elif target == "private":
        ref = _note(kb, "Unlisted station", scope={"visibility": "private"})
    else:
        other = crystals.create(kb, "Other", agent="person:ann")["id"]
        ref = _note(kb, "Unlisted station", crystal=other)
    token = _sign_in(svc, write=True, crystals=[main, other] if target == "denied" else [main])["access_token"]
    sid = _open_mcp(svc, token)
    if target == "denied":
        _choose(svc, svc.get(f"{API}/grants").json()["grants"][0]["id"], "deny", crystal=other)
    seen = _note(kb, "Visible station")
    payload = {**BOILER[0]["payload"], "body": {"ru": rf"[[{seen}|Станция]]: [[{ref}\|Г-4]]"}}
    args = {"crystal": main, "proposals": [*BOILER, {"target": "atom", "payload": payload}]}
    answer = _tool(svc, token, sid, "amemo_submit", args)
    assert _refused(answer) == "check_rejected"
    assert [x for x in answer["structuredContent"]["issues"] if x["severity"] == "violation"] == [{
        "code": "ref_unknown", "severity": "violation", "ref": "proposals[1]", "path": "body.ru",
        "message": "No such record: link 2 in this text. Use amemo_search or leave plain words."}]
    assert ref[4:] not in json.dumps(answer) and "Unlisted station" not in json.dumps(answer)
    payload["aliases"] = [ref]
    assert _refused(_tool(svc, token, sid, "amemo_submit", args)) == "not_found"


def test_submit_can_keep_a_private_link_but_cannot_copy_or_erase_it(svc, kb):
    svc.open_()
    hidden = _note(kb, "Unlisted station", scope={"visibility": "private"})
    link = f"[[{hidden}|G-4]]"
    source = _note(kb, "Inspection", body=link)
    token = _sign_in(svc, write=True, crystals=[str(_main(kb))])["access_token"]
    sid = _open_mcp(svc, token)

    def submit(text):
        payload = {**BOILER[0]["payload"], "body": {"en": text}}
        return _tool(svc, token, sid, "amemo_submit", {"proposals": [{
            "target": "atom", "record_id": source[4:], "base_revision": 1, "payload": payload}]})

    assert _refused(submit(f"{link} and {link}")) == "check_rejected"
    assert _refused(submit("Edited with no link.")) == "hidden_references"
    answer = submit(f"Inspect {link}.")
    assert not answer.get("isError"), answer
    assert hidden not in json.dumps(answer)
    stored = kb.execute("SELECT payload FROM atom_revision WHERE atom_id=%s ORDER BY n DESC LIMIT 1",
                        (source[4:],)).fetchone()[0]
    assert stored["body"]["en"] == f"Inspect {link}."


def test_submit_can_link_to_a_read_only_record_but_cannot_edit_it(svc, kb):
    from amemo import crystals

    svc.open_()
    main = str(_main(kb))
    other = crystals.create(kb, "Library", agent="person:ann")["id"]
    ref = _note(kb, "Station", crystal=other)
    token = _sign_in(svc, write=True, crystals=[main, other])["access_token"]
    sid = _open_mcp(svc, token)
    _choose(svc, svc.get(f"{API}/grants").json()["grants"][0]["id"], "read", crystal=other)
    payload = {**BOILER[0]["payload"], "body": {"en": f"Inspect [[{ref}|G-4]]."}}
    args = {"crystal": main, "proposals": [{"target": "atom", "payload": payload}]}
    answer = _tool(svc, token, sid, "amemo_submit", args)
    assert not answer.get("isError"), answer
    args["proposals"][0].update(record_id=ref[4:], base_revision=1)
    assert _refused(_tool(svc, token, sid, "amemo_submit", args)) == "crystal_read_only"


def test_a_cloud_edit_keeps_references_the_chat_cannot_see(svc, kb):
    """NEW-8: the chat sees a record without its references to hidden records; its edit keeps them in the stored
    record. Where a hidden reference cannot be kept safely (the body text), the edit is refused and nothing changes."""
    from amemo import crystals, records
    from amemo.records import Item

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    hidden = _note(kb, "team target", crystal=team)
    seen = _note(kb, "visible target")
    made = records.commit(kb, [Item("atom", {"kind": "note", "label": {"en": "about both"}, "body": {"en": "plain"},
                                             "about": [hidden, seen], "basis": "author"})], agent="person:ann")
    edited = str(made.revisions[0].record_id)
    mention = _note(kb, "mentions hidden", body=f"see {hidden}")
    signed = _sign_in(svc, write=True)
    token = signed["access_token"]
    sid = _open_mcp(svc, token)
    shown = _tool(svc, token, sid, "amemo_get", {"refs": [f"atm:{edited}"]})["structuredContent"]["records"][0]
    assert hidden not in json.dumps(shown)                       # the chat does not see the hidden reference
    payload = {"kind": "note", "label": {"en": "about both, renamed"}, "body": {"en": "plain"}, "about": [seen],
               "summary_plain": {"en": "about both, renamed"}, "basis": "assumed"}     # a model cannot claim author
    done = _tool(svc, token, sid, "amemo_submit", {"proposals": [{"target": "atom", "record_id": edited,
                                                                  "base_revision": 1, "payload": payload}]})
    assert not done.get("isError"), done
    # a model's edit is a new revision (it may wait for review): read the newest one, not the current view
    stored = kb.execute("SELECT payload FROM atom_revision WHERE atom_id = %s ORDER BY n DESC LIMIT 1",
                        (edited,)).fetchone()[0]
    assert stored["label"]["en"] == "about both, renamed"
    assert hidden in json.dumps(stored["about"]) and seen in json.dumps(stored["about"])     # nothing was lost
    before = _rows(kb, mention)
    refused = _tool(svc, token, sid, "amemo_submit", {"proposals": [{
        "target": "atom", "record_id": mention.split(":")[1], "base_revision": 1,
        "payload": {"kind": "note", "label": {"en": "mentions hidden"}, "body": {"en": "see atm:hidden"},
                    "summary_plain": {"en": "mentions hidden"}, "basis": "author"}}]})
    assert refused.get("isError") and refused["structuredContent"]["code"] == "hidden_references"
    assert _rows(kb, mention) == before


def test_a_crystal_closed_to_a_chat_is_gone_before_ranking_and_one_closed_to_programs_is_not(svc, kb):
    from amemo import crystals, rights

    svc.open_()
    main = str(_main(kb))
    other = crystals.create(kb, "Forbidden", agent="person:ann")["id"]
    visible = _note(kb, "raven")
    hidden = _note(kb, "raven raven raven", crystal=other)
    # Give the cloud client every active crystal, including the three system destinations.
    granted = [str(c[0]) for c in kb.execute("SELECT id FROM crystal WHERE retired_at IS NULL")]
    assert {main, other} <= set(granted)
    token = _sign_in(svc, write=True, crystals=granted)["access_token"]
    sid = _open_mcp(svc, token)
    owner = svc.app.state.settings.agent
    # what is chosen for the programs of this computer says nothing about a chat: it has rights of its own
    rights.choose(kb, owner, "*", seen=rights.version(kb, owner), crystal=uuid.UUID(other), mode="deny")
    assert not _tool(svc, token, sid, "amemo_get", {"refs": [hidden]}).get("isError")
    assert not _tool(svc, token, sid, "amemo_graph_roles", {}).get("isError")
    _choose(svc, svc.get(f"{API}/grants").json()["grants"][0]["id"], "deny", crystal=other)
    got = _tool(svc, token, sid, "amemo_search", {"query": "raven", "limit": 1})
    assert [item["ref"] for item in got["structuredContent"]["items"]] == [visible]
    assert _refused(_tool(svc, token, sid, "amemo_get", {"refs": [hidden]})) == "not_found"
    assert _refused(_tool(svc, token, sid, "amemo_graph_roles", {})) == "off_for_cloud"    # needs every crystal
    # writing was given as well: the closed crystal takes nothing from the chat, the open one does
    assert _refused(_tool(svc, token, sid, "amemo_submit", {"proposals": BOILER, "crystal": str(other)})) == \
        "not_found"
    assert kb.execute("SELECT count(*) FROM atom WHERE crystal = %s", (other,)).fetchone()[0] == 1
    wrote = _tool(svc, token, sid, "amemo_submit", {"proposals": BOILER, "crystal": main})
    assert not wrote.get("isError"), wrote
    empty = _sign_in(svc, crystals=[other])["access_token"]
    empty_sid = _open_mcp(svc, empty)
    _choose(svc, svc.get(f"{API}/grants").json()["grants"][0]["id"], "deny", sort="own")       # sees nothing at all
    assert _tool(svc, empty, empty_sid, "amemo_search", {"query": "raven"})["structuredContent"]["items"] == []
    assert _tool(svc, empty, empty_sid, "amemo_news", {})["structuredContent"]["crystals"] == []


def test_keeping_hidden_references_does_not_open_the_name_check(svc, kb):
    """R4-1: a cloud edit that keeps a hidden reference must not make that record visible to the duplicate check:
    a new person with the hidden record's name gets the same outcome as one with any other name."""
    from amemo import records
    from amemo.records import Item

    svc.open_()
    made = records.commit(kb, [Item("atom", {"kind": "person", "label": {"ru": "Тайная Персона"},
                                             "scope": {"visibility": "private"}})], agent="person:ann")
    hidden = f"atm:{made.revisions[0].record_id}"
    holders = []
    for n in range(2):
        held = records.commit(kb, [Item("atom", {"kind": "note", "label": {"en": f"holder {n}"},
                                                 "body": {"en": "plain"}, "summary_plain": {"en": "plain"},
                                                 "about": [hidden], "basis": "author"})], agent="person:ann")
        holders.append(str(held.revisions[0].record_id))
    signed = _sign_in(svc, write=True)
    token = signed["access_token"]
    sid = _open_mcp(svc, token)

    def batch(holder, name):
        edit = {"target": "atom", "record_id": holder, "base_revision": 1,
                "payload": {"kind": "note", "label": {"en": "holder, renamed"}, "body": {"en": "plain"},
                            "summary_plain": {"en": "plain"}, "basis": "assumed"}}
        person = {"target": "atom", "payload": {"kind": "person", "label": {"ru": name},
                                                "summary_plain": {"ru": name}, "basis": "assumed"}}
        answer = _tool(svc, token, sid, "amemo_submit", {"proposals": [edit, person]})
        return bool(answer.get("isError")), (answer.get("structuredContent") or {}).get("code")

    assert batch(holders[0], "Тайная Персона") == batch(holders[1], "Совсем Другая")


def test_a_chat_cannot_plant_or_attach_a_hidden_id_through_kept_references(svc, kb):
    """R4-2: only real reference fields are kept, an id is kept only where the stored record already holds it, and a
    chat that knows a hidden UUID or key cannot plant it (aliases, body) or attach a new record to it (derived_from,
    a link by key) in a batch that keeps it."""
    from amemo import crystals, records
    from amemo.records import Item

    svc.open_()
    team = str(crystals.create(kb, "Team", agent="person:ann")["id"])
    made = records.commit(kb, [Item("atom", {"kind": "note", "key": "secret-key", "label": {"en": "team secret"},
                                             "body": {"en": "team secret"}, "basis": "author"})], agent="person:ann",
                          crystal=team)
    hidden = f"atm:{made.revisions[0].record_id}"
    held = records.commit(kb, [Item("atom", {"kind": "note", "label": {"en": "holder"}, "body": {"en": "plain"},
                                             "summary_plain": {"en": "plain"}, "about": [hidden],
                                             "basis": "author"})], agent="person:ann")
    holder = str(held.revisions[0].record_id)
    before = _rows(kb, hidden)
    signed = _sign_in(svc, write=True)
    token = signed["access_token"]
    sid = _open_mcp(svc, token)
    note = {"kind": "note", "label": {"en": "plant"}, "body": {"en": "plant"}, "summary_plain": {"en": "plant"},
            "basis": "assumed"}
    for planted in ({**note, "aliases": [hidden]}, {**note, "body": {"en": f"see {hidden}"}},
                    {**note, "derived_from": [hidden]}):
        answer = _tool(svc, token, sid, "amemo_submit", {"proposals": [{"target": "atom", "payload": planted}]})
        assert answer.get("isError") and answer["structuredContent"]["code"] == "not_found", planted
    edit = {"target": "atom", "record_id": holder, "base_revision": 1,
            "payload": {"kind": "note", "label": {"en": "holder, renamed"}, "body": {"en": "plain"},
                        "summary_plain": {"en": "plain"}, "basis": "assumed"}}
    linked = _tool(svc, token, sid, "amemo_submit", {
        "proposals": [edit, {"target": "atom", "payload": {**note, "ref": "@n"}}],
        "links": [{"rel": "depends_on", "src": "@n", "dst": "atm:secret-key"}]})
    assert linked.get("isError"), linked                            # the key does not reach the kept record
    assert _rows(kb, hidden) == before


def test_the_status_names_the_real_cloud_port(serve, kb, docs, tmp_path):
    """The address hint shows the port the tunnel must lead to: the one this service really uses."""
    client = serve({"AMEMO_DOCS": str(docs), "AMEMO_STATE": str(tmp_path / "state"), "AMEMO_CLOUD_PORT": "9123"})
    assert client.get(API).json()["cloud_port"] == 9123


def test_an_edit_does_not_bring_back_a_record_retired_while_it_was_checked(kb, docs, store, monkeypatch):
    """The _end_redirect race: a record is merged (superseded) after the check passed and before the write. The
    write refuses (check._decide reads the status again under FOR NO KEY UPDATE and raises _Retired) instead of
    bringing the record back into use and ending its merge redirect. A regression guard: the code already did it."""
    from amemo import api, check, records
    from amemo.records import Item

    made = records.commit(kb, [Item("atom", {"kind": "note", "label": {"en": "soon merged"}, "body": {"en": "x"},
                                             "summary_plain": {"en": "x"}, "basis": "author"})], agent="person:ann")
    rid = made.revisions[0].record_id
    real = check._write

    def merged_meanwhile(conn, *args, **kwargs):
        conn.execute("UPDATE atom SET status = 'superseded' WHERE id = %s", (rid,))
        return real(conn, *args, **kwargs)

    monkeypatch.setattr(check, "_write", merged_meanwhile)
    with pytest.raises(api.CheckRejected) as refused:            # check._decide re-reads the status under the lock
        api.submit(kb, store, docs, agent="model:cloud-x", proposals=[{
            "target": "atom", "record_id": str(rid), "base_revision": 1,
            "payload": {"kind": "note", "label": {"en": "edited"}, "body": {"en": "x"}, "summary_plain": {"en": "x"},
                        "basis": "assumed"}}])
    assert "retired_record" in json.dumps(refused.value.issues, default=str)
    # the merge ran inside the refused write's transaction, so the rollback undoes it too; what matters is that
    # no edit was written over the retired record
    assert kb.execute("SELECT count(*), max(n) FROM atom_revision WHERE atom_id = %s", (rid,)).fetchone() == (1, 1)


def test_a_kind_used_only_by_a_private_record_is_not_in_the_cloud_vocabulary(kb):
    from ontology_support import activate_library
    from psycopg.types.json import Jsonb

    from amemo import api, cloud_scope, records
    from amemo.records import Item

    definition = {"scheme": "kind", "code": "privateonly", "family": "work", "label": {"en": "Private only"}}
    kb.execute("INSERT INTO concept (scheme, code, data, origin, updated_at) VALUES ('kind', 'privateonly', %s, "
               "'agent', now())", (Jsonb(definition),))
    activate_library(kb)
    assert "privateonly" in {e["code"] for e in api.vocab_entries(kb, "kind")}
    records.commit(kb, [Item("atom", {"kind": "privateonly", "label": {"en": "secret kind user"},
                                      "scope": {"visibility": "private"}})], agent="person:ann")
    entries = cloud_scope.vocab(kb, cloud_scope.Scope(frozenset({_main(kb)})), "kind", api.vocab_entries(kb, "kind"))
    assert "privateonly" not in {e["code"] for e in entries}
