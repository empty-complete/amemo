"""«Добавить компьютер» (net-10; spec «Доступ», «Второй компьютер»): the first computer makes one link for all its
cloud crystals, the second pastes it into «Подключить кристалл» and joins every crystal with one click.

The link is `amemo-add:` and base64url of JSON, up to 8 KB and 20 crystals:
{"v": 1, "uid": "…", "name": "Анна", "crystals": [{"url", "crystal", "name", "code"}]}. Each code is a device
invitation for this person made on that server with this computer's own token, for 24 hours. A crystal that does
not answer goes into the link without a code. The link is like a password: it lives only in the answer (no-store)
and in the window of the first computer, never on disk or in a log.

The second computer takes the uid and the name of the link: the first crystal joins by a device invitation made for
that uid, and remote.add takes the id (identity.adopt) when the person pressed «Подключить» — the same yes as the
window's «Вы там: Анна». Every crystal answers with one row: connected, unreachable, waits (no code in the link: it
is joined by the key later) or refused (the code is spent or closed).
"""
from __future__ import annotations

import base64
import binascii
import json
import logging
from datetime import datetime, timedelta, timezone

import psycopg

from . import identity, remote

log = logging.getLogger("amemo.pair")

PREFIX = "amemo-add:"
MAX_LINK = 8192
MAX_CRYSTALS = 20
HOURS = 24


class PairError(remote.RemoteError):
    """A refusal of the link: bad_link (400), nothing_connected (409), too_large (413)."""

    def __init__(self, message: str, code: str = "bad_link", status: int = 400) -> None:
        super().__init__(message, code=code, status=status)


def _encode(doc: dict) -> str:
    raw = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode()
    return PREFIX + base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode(link) -> dict:
    """The link → its document; anything else, a longer one or more than 20 crystals — PairError bad_link."""
    if not isinstance(link, str):
        raise PairError("link: the text amemo-add:… is required")
    text = link.strip()
    at = text.find(PREFIX)
    if at < 0:
        raise PairError("this is not a link for a second computer (amemo-add:…)")
    body = text[at + len(PREFIX):].split()[0] if text[at + len(PREFIX):].strip() else ""
    if not body or len(body) > MAX_LINK:
        raise PairError("the link is empty or longer than 8 KB")
    try:
        doc = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except (binascii.Error, ValueError, UnicodeDecodeError):
        raise PairError("the link is broken: paste it again") from None
    if not isinstance(doc, dict) or doc.get("v") != 1 or not isinstance(doc.get("uid"), str):
        raise PairError("the link is of another version: update amemo")
    crystals = doc.get("crystals")
    if not isinstance(crystals, list) or not crystals or len(crystals) > MAX_CRYSTALS:
        raise PairError(f"the link names 1 to {MAX_CRYSTALS} crystals")
    for c in crystals:
        if not isinstance(c, dict) or not isinstance(c.get("url"), str) or not isinstance(c.get("crystal"), str):
            raise PairError("the link is broken: paste it again")
        if c.get("code") is not None and not isinstance(c["code"], str):
            raise PairError("the link is broken: paste it again")
    return doc


def make(conn: psycopg.Connection, *, agent: str, opener=None) -> dict:
    """The link of the first computer: a device invitation for this person on every connected crystal (24 hours).
    Returns {link, expires_at, crystals: [{crystal, name, state}]}; state ready or unreachable."""
    me = identity.show(conn, agent)
    rows = conn.execute(
        "SELECT r.url, r.crystal, r.token, r.member, coalesce(r.crystal_name, c.name, r.name) FROM remote r "
        "LEFT JOIN crystal c ON c.id = r.crystal WHERE r.token <> '' AND r.crystal IS NOT NULL "
        "AND r.state <> 'removed' ORDER BY r.name LIMIT %s", (MAX_CRYSTALS,)).fetchall()
    if not rows:
        raise PairError("no cloud crystal is connected here", code="nothing_connected", status=409)
    crystals, shown = [], []
    for url, crystal, token, member, name in rows:
        item = {"url": url, "crystal": str(crystal), "name": name}
        state = "unreachable"
        try:
            made = remote._request("POST", f"{url}/api/v1/team/invitations", token=token, opener=opener,
                                   body={"member": str(member or me["uid"]), "hours": HOURS})
            if isinstance(made.get("code"), str) and made["code"]:
                item["code"] = made["code"]
                state = "ready"
        except remote.RemoteError as e:
            log.info("no device invitation from %s: %s", url, e.code)
            state = "closed" if e.status in (401, 403) else "unreachable"
        crystals.append(item)
        shown.append({"crystal": str(crystal), "name": name, "state": state})
    doc = {"v": 1, "uid": me["uid"], "name": me["name"], "crystals": crystals}
    link = _encode(doc)
    if len(link) > MAX_LINK + len(PREFIX):
        raise PairError("the link would be longer than 8 KB", code="too_large", status=413)
    expires = datetime.now(timezone.utc) + timedelta(hours=HOURS)
    return {"link": link, "expires_at": expires.isoformat(), "crystals": shown}


def _state(e: Exception) -> str:
    code = getattr(e, "code", None)
    if code == "already_connected":
        return "connected"
    if code in ("unreachable", "bad_answer") or getattr(e, "status", 0) >= 500:
        return "unreachable"
    return "refused"


def _by_key(conn, c: dict, doc: dict, agent: str, key_one) -> dict | None:
    """A crystal of the link without a usable code: the key of this computer, when this base is the person of the link
    (the first crystal took its id) and has its key. None — not tried or refused by key: the row waits."""
    from . import keyfile

    if identity.show(conn, agent)["uid"] != doc["uid"] or keyfile._own(conn) is None:
        return None
    try:
        return key_one(c["url"], c["crystal"])
    except remote.RemoteError as e:
        if e.code in ("unreachable", "bad_answer") or e.status >= 500:
            raise
        log.info("pair: %s does not take the key: %s", c["url"], e.code)
        return None


def connect(conn: psycopg.Connection, link, *, agent: str, connect_one=None, key_one=None) -> dict:
    """«Подключить» on the second computer: every crystal of the link in turn. connect_one(url, code, uid) is
    api.remote_connect bound to this person (preview, remote.add with the yes, sync.attach); it returns its answer.
    The uid of the link is the yes for the device invitations of that uid only (member): a server that names another
    person is still refused. The name of the link becomes the name of the Profile when the uid of the link was taken
    here."""
    from . import sync
    if connect_one is None:
        from . import api

        def connect_one(url, code, uid):
            return api.remote_connect(conn, agent=agent, url=url, code=code, member=uid)
    if key_one is None:
        from . import api

        def key_one(url, crystal):
            return api.remotes_key(conn, url, crystal, agent=agent)
    from . import key_join

    doc = decode(link)
    key_join.offer([(c["url"], c["crystal"]) for c in doc["crystals"]], uid=doc["uid"])
    rows, made = [], []
    for c in doc["crystals"]:
        name = c.get("name") if isinstance(c.get("name"), str) else None
        # a revoked or detached connection is joined again (remote.preview counts it as not connected)
        here = conn.execute("SELECT 1 FROM remote WHERE crystal::text = %s AND token <> '' "
                            "AND coalesce(sync_state, '') <> ALL(%s)", (c["crystal"], list(sync.STOPPED))).fetchone()
        if here:
            rows.append({"crystal": c["crystal"], "name": name, "state": "connected"})
            continue
        try:
            if not c.get("code"):
                done = _by_key(conn, c, doc, agent, key_one)
                if done is None:
                    rows.append({"crystal": c["crystal"], "name": name, "state": "waits"})
                    continue
            else:
                try:
                    done = connect_one(c["url"], c["code"], doc["uid"])
                except remote.RemoteError as e:      # the code is spent or expired: the key may still let it in
                    if e.code != "invitation_invalid":
                        raise
                    done = _by_key(conn, c, doc, agent, key_one)
                    if done is None:
                        raise
            made.append(done)
            rows.append({"crystal": c["crystal"], "name": name, "state": "connected", "remote": done.get("name")})
        except remote.RemoteError as e:              # one crystal does not stop the others
            log.info("pair: %s refused: %s", c["url"], getattr(e, "code", type(e).__name__))
            rows.append({"crystal": c["crystal"], "name": name, "state": _state(e),
                         "code": getattr(e, "code", None)})
    me = identity.show(conn, agent)
    if me["uid"] == doc["uid"] and isinstance(doc.get("name"), str) and doc["name"].strip() \
            and doc["name"] != me["name"]:
        try:
            identity.rename(conn, agent, doc["name"])
        except Exception as e:                       # noqa: BLE001 — the name stays as it was; the crystals are in
            log.info("pair: the name of the link is not taken: %s", e)
    return {"name": doc.get("name"), "crystals": rows, "remotes": [m["name"] for m in made if m.get("name")]}
