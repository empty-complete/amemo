"""«Добавить компьютер» (net-10; spec «Доступ», «Второй компьютер»): the first computer makes one link for all its
cloud crystals, the second pastes it into «Подключить кристалл» and joins every crystal with one click.

The link is `amemo-add:` and base64url of JSON, up to 8 KB and 20 crystals:
{"v": 1, "uid": "…", "name": "Анна", "id": "…", "crystals": [{"url", "crystal", "name", "code"}]}. Each code is a
device invitation for this person made on that server with this computer's own token, for 24 hours. A crystal that
does not answer goes into the link without a code. id — the public id of the person's key, when the first computer
has one (never the secret). The link is like a password: it lives only in the answer (no-store) and in the window of
the first computer, never on disk or in a log.

The second computer takes the uid and the name of the link: the first crystal joins by a device invitation made for
that uid, and remote.add takes the id (identity.adopt) when the person pressed «Подключить» — the same yes as the
window's «Вы там: Анна». Every crystal answers with one row: connected, unreachable, waits (no code in the link: it
is joined by the key later), other_id (a crystal connected here knows this computer under another id: the join by the
id of the link is not done) or refused (the code is spent or closed).

The same press gives this computer the id of the link (keyfile.take): the key of this computer goes to the servers
under that id unsigned, and the first computer signs it after «Ноутбук ваш?» · «Да». The id comes from the link the
person copied on the first computer, never from the answer of a server.
"""
from __future__ import annotations

import base64
import binascii
import json
import logging
import uuid
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.types.json import Jsonb

from . import identity, keys, remote

log = logging.getLogger("amemo.pair")

PREFIX = "amemo-add:"
MAX_LINK = 8192
MAX_CRYSTALS = 20
HOURS = 24
ASK_SECONDS = 10.0             # a crystal that hangs does not hold «Подключить» for a minute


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
    id_ = _id_here(conn, me["uid"])
    if id_ is not None:
        doc["id"] = id_
    link = _encode(doc)
    if len(link) > MAX_LINK + len(PREFIX):
        raise PairError("the link would be longer than 8 KB", code="too_large", status=413)
    expires = datetime.now(timezone.utc) + timedelta(hours=HOURS)
    return {"link": link, "expires_at": expires.isoformat(), "crystals": shown}


def _id_here(conn, uid: str) -> str | None:
    """The id of the person on this computer for the link: only an id this computer goes by (open, locked or absent);
    a lost key file (missing) and no key give none."""
    from . import keyfile, person_keys

    state = person_keys.HOME[0]
    if state is None:
        return None
    try:
        found = keyfile.settle(conn, state, uuid.UUID(uid))
    except keyfile.KeyfileError:
        return None
    return found["id"] if found["state"] in ("open", "locked", "absent") else None


def _there(conn, crystal: str) -> list[dict]:
    """The ids of this person a connected crystal names, by the token of this computer. No answer, an answer that is not
    ours, or a server without keys — none: one crystal does not stop the others (read-20 keys-4)."""
    from . import person_keys, sync

    row = conn.execute("SELECT name FROM remote WHERE crystal::text = %s AND token <> ''", (crystal,)).fetchone()
    if row is None:
        return []
    try:
        transport = sync.transport_for(conn, row[0])
        transport.timeout = min(getattr(transport, "timeout", ASK_SECONDS), ASK_SECONDS)
        got = person_keys._call(transport, "GET", "/api/v1/sync/keys")
        return [i for i in got["ids"] if isinstance(i, dict)] if got else []
    except Exception as e:                           # noqa: BLE001 — a page of another site, a list for an object
        log.info("pair: %s names no ids: %s", row[0], type(e).__name__)
        return []


def _take_id(conn, doc: dict, agent: str, crystal: str, before: set[str]) -> bool:
    """The id of the link becomes the id of this computer («Подключить» is the press): only under the uid of the link,
    only where there is no id yet or one nobody knows (keyfile.loose), and never past a server that names other ids of
    this person (then the question «Ваш id сделан …» stays). The link alone is no proof, every member knows the uid,
    and a server that came with the link is no proof either (read-18 keys-3, read-20 keys-0): a crystal of this
    computer must name this id for this person too, one connected before the link when there was one. An id held here
    without its secret is never changed by a link: the next exchange brings the question with the full id to the
    Profile. No crystal names an id yet (the key of the first computer has not come there): the question waits too, and
    no second key is made by itself. True — taken now."""
    from . import keyfile, person_keys

    state = person_keys.HOME[0]
    uid = identity.show(conn, agent)["uid"]
    if state is None or not keys.valid_id(doc.get("id")) or uid != doc["uid"]:
        return False
    try:
        own = keyfile.settle(conn, state, uuid.UUID(uid))
    except keyfile.KeyfileError:
        return False
    if own["state"] != "none" and (own["state"] == "absent" or own["id"] is None
                                   or own["id"] != keyfile.loose(conn)):
        return False
    named = _there(conn, crystal)
    if not named:
        # link: no crystal has said it. A later link takes the place of such a question, never of one a server asked
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET "
                     "value = EXCLUDED.value WHERE meta.value ? 'link'", (
                         f"keys_ask:{crystal}",
                         Jsonb({"ids": [doc["id"]], "id": doc["id"], "computers": [], "link": True})))
        return False
    if before and crystal not in before:
        return False
    if not any(i.get("id") == doc["id"] and i.get("state") in ("bound", "waiting") for i in named):
        return False
    if any(doc["id"] not in (value.get("ids") or []) for value in person_keys.asked_by(conn).values()
           if not value.get("link")):
        return False
    try:
        return keyfile.take(conn, state, uuid.UUID(uid), doc["id"])
    except keyfile.KeyfileError as e:                # keys do not work here: the crystals are in all the same
        log.info("pair: the id of the link is not taken: %s", e.code)
        return False


def _state(e: Exception) -> str:
    code = getattr(e, "code", None)
    if code == "already_connected":
        return "connected"
    if code == "identity_remote":        # a connected crystal knows this computer under another id: nothing is spent
        return "other_id"
    if code in ("unreachable", "bad_answer") or getattr(e, "status", 0) >= 500:
        return "unreachable"
    return "refused"


def _by_key(conn, c: dict, doc: dict, agent: str, key_one) -> dict | None:
    """A crystal of the link without a usable code: the key of this computer, when this base is the person of the link
    (the first crystal took its id) and has its key. None — not tried or refused by key: the row waits. A key the
    first computer has not signed yet is not tried, nor one nobody knows (keyfile.loose): every server would refuse
    it."""
    from . import keyfile, person_keys

    own = keyfile._own(conn)
    if identity.show(conn, agent)["uid"] != doc["uid"] or own is None or keyfile.loose(conn) is not None:
        return None
    state = person_keys.HOME[0]
    try:
        held = keyfile.read(state) if state is not None else None
    except keyfile.KeyfileError:
        return None
    if (keyfile._ours(conn, held) or {}).get("state") == "absent" \
            and not person_keys.vouched(conn, own[0], held["computer"]["id"]):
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
    here, and its id the id of this computer once a crystal of the link names it too (_take_id)."""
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
    taken = known = False
    before = {r[0] for r in conn.execute("SELECT crystal::text FROM remote WHERE crystal IS NOT NULL AND token <> '' "
                                         "AND coalesce(sync_state, '') <> ALL(%s)", (list(sync.STOPPED),)).fetchall()}
    for c in doc["crystals"]:
        name = c.get("name") if isinstance(c.get("name"), str) else None
        # a revoked or detached connection is joined again (remote.preview counts it as not connected)
        if c["crystal"] in before:
            rows.append({"crystal": c["crystal"], "name": name, "state": "connected"})
            known = True
            taken = _take_id(conn, doc, agent, c["crystal"], before) or taken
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
            taken = _take_id(conn, doc, agent, c["crystal"], before) or taken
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
    if taken and known:        # the crystals connected before have no first exchange: they get the key now
        from . import person_keys
        person_keys._push_all(conn)
    # remotes — whose first exchange starts now; a crystal kept in brief gets none (net-9)
    return {"name": doc.get("name"), "crystals": rows,
            "remotes": [m["name"] for m in made if m.get("name") and m.get("keep") != "brief"]}
