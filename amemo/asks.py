"""Заявки на доступ (net-14; spec «Доступ», «Заявки»): a person asks a server they are not connected to.

Server: POST /api/v1/asks {link, code_hash, name, note} without a sign-in — the link is the code of an open crystal
link (about_link); the person's amemo made the invitation code itself and sends only its hash. «Принять» turns the
hash into an ordinary invitation (30 days, invitation.ask); «Подключить» is then the ordinary join with the code the
asker keeps. POST /asks/look {code_hash} says how it stands; POST /asks/withdraw closes it. A wrong or closed link,
a hash that is not one and an unknown hash answer alike (404 not_found).

A request may carry a proof (key_join.by_code): signed by the computer of the asker for this server, crystal, code and
link, within five minutes. When its id is accepted here for that uid, the row names the person as proven. Another id
proves nothing: for an author the row keeps the uid as a claim («Называет себя автором 128 записей»), for anybody else
it is a request without a signature. The administrator answers in every case.

Own amemo: the row `asked` holds the code (like remote.token; not in a copy). The answer is asked by
POST /asks/look at most once in five minutes for the first day, then once an hour, and only for asks that wait.
"""
from __future__ import annotations

import json
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import psycopg

from . import about, keys, limits, names, team
from .ids import uuid7

HASH = re.compile(r"^sha256:[0-9a-f]{64}$")
NAME_MAX, NOTE_MAX = 200, 300
DAYS = 30
ROLES = ("reader", "member", "admin")


class AskError(team.TeamError):
    def __init__(self, message: str, *, code: str, status: int = 400, extra: dict | None = None):
        super().__init__(message, code=code, extra=extra)
        self.status = status


def _gone() -> AskError:
    return AskError("no such request or link", code="not_found", status=404)


def _text(value, field: str, most: int, *, required: bool) -> str | None:
    if value in (None, "") and not required:
        return None
    if not isinstance(value, str) or not value.strip():
        raise AskError(f"{field}: 1 to {most} characters", code="bad_request")
    if len(value) > most:
        raise AskError(f"{field}: at most {most} characters", code="too_long")
    try:
        return names.plain(value.strip())
    except names.NotPlain:
        raise AskError(f"{field}: hidden characters", code="hidden_character") from None


# --- the team server ---

def ask(conn: psycopg.Connection, body, *, address: str | None = None, server: str | None = None) -> dict:
    """A request by a crystal link. The same hash a second time changes nothing and answers the same. server — the
    public_url a proof must be signed for. Signed by the accepted id of a member: 409 member, they are here already."""
    from . import key_join
    body = body if isinstance(body, dict) else {}
    code_hash = body.get("code_hash")
    found = about.link(conn, body.get("link") if isinstance(body.get("link"), str) else "-" * 32)
    if found is None or not isinstance(code_hash, str) or not HASH.match(code_hash):
        raise _gone()
    name = _text(body.get("name"), "name", NAME_MAX, required=True)
    note = _text(body.get("note"), "note", NOTE_MAX, required=False)
    with conn.transaction():
        team._lock(conn)
        again = conn.execute("SELECT state FROM access_ask WHERE code_hash = %s", (code_hash,)).fetchone()
        if again is not None:
            return {"state": again[0]}
        if conn.execute("SELECT 1 FROM invitation WHERE hash = %s", (code_hash,)).fetchone():
            raise _gone()
        key = limits.address_key(address, limits.DAY_PREFIX) if address and _public(address) else None
        if key is not None:
            n, first = conn.execute(
                "SELECT count(*), ceil(extract(epoch FROM min(created_at) + interval '24 hours' - now())) "
                "FROM access_ask WHERE address = %s AND created_at > now() - interval '24 hours'", (key,)).fetchone()
            if n >= limits.ASKS_A_DAY:
                raise AskError("too many requests from this address today: try again tomorrow", code="too_many",
                               status=429, extra={"retry_after": max(3601, int(first or 3601))})
        # an expired request holds no place (asks-pair-3): only look() still names it, as closed
        if conn.execute("SELECT count(*) FROM access_ask WHERE state = 'waiting' AND expires_at > now()"
                        ).fetchone()[0] >= limits.ASKS:
            raise AskError("requests are not accepted now", code="asks_off", status=429)
        signed = key_join.by_code(conn, body.get("proof"), server=server, code_hash=code_hash,
                                  link_hash=team.digest(body["link"]))
        uid = person_id = kept = None
        if signed is not None and signed["accepted"]:
            uid, person_id, kept = signed["uid"], signed["id"], signed["join"]
            if team.uid_state(conn, uid) == "member":
                raise AskError("you are a member of this crystal already", code="member", status=409)
        elif signed is not None and team.uid_state(conn, signed["uid"]) in ("author", "service"):
            # another id proves nothing (a server made again from a bundle has only ids of the bundle), but the author
            # it names is the question for the administrator: «Это автор» at once, not after a refused join. A member
            # and a removed one stay unnamed, and the asker hears the same as anybody
            uid, kept = signed["uid"], _shown(signed)
        lid = found[0]
        waiting = conn.execute("SELECT id FROM access_ask WHERE link = %s AND state = 'waiting' "
                               "AND expires_at > now() ORDER BY (person_id IS NOT NULL), created_at", (lid,)).fetchall()
        if len(waiting) >= limits.ASKS_BY_LINK:              # the oldest without an accepted id gives way: its look
            conn.execute("DELETE FROM access_ask WHERE id = %s", (waiting[0][0],))    # gets 404, shown as closed
        aid = uuid7()
        conn.execute("INSERT INTO access_ask (id, code_hash, link, name, note, address, uid, person_id, proof, "
                     "expires_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, now() + %s)",
                     (aid, code_hash, lid, name, note, key, uid, person_id, kept, timedelta(days=DAYS)))
        # no row in access_log: rows of a request without a sign-in could never be pruned (the trigger of 0034)
    return {"state": "waiting"}


def _shown(signed: dict | None) -> str | None:
    """The join kept with a request: its id is shown beside the accepted one. An id the asker did not prove to hold is
    only a name anybody can give, so nothing of it is kept."""
    return signed["join"] if signed is not None and signed["proved"] else None


def _public(address: str) -> bool:
    import ipaddress
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return ip.is_global


def look(conn: psycopg.Connection, code_hash) -> dict:
    """How a request stands: waiting, yes (with the role), no or closed; an unknown hash — 404."""
    if not isinstance(code_hash, str) or not HASH.match(code_hash):
        raise _gone()
    row = conn.execute("SELECT state, role, expires_at < now() FROM access_ask WHERE code_hash = %s",
                       (code_hash,)).fetchone()
    if row is None:
        raise _gone()
    state = "closed" if row[0] == "waiting" and row[2] else row[0]
    return {"state": state, **({"role": row[1]} if state == "yes" else {})}


def withdraw(conn: psycopg.Connection, code_hash) -> None:
    """«Отозвать»: a waiting request closes; an accepted one loses its invitation."""
    if not isinstance(code_hash, str) or not HASH.match(code_hash):
        raise _gone()
    with conn.transaction():
        row = conn.execute("UPDATE access_ask SET state = 'closed', proof = NULL, answered_at = coalesce(answered_at, "
                           "now()) WHERE code_hash = %s AND state IN ('waiting', 'yes') RETURNING invitation",
                           (code_hash,)).fetchone()
        if row is not None and row[0] is not None:
            conn.execute("UPDATE invitation SET expires_at = greatest(now(), created_at + interval '1 microsecond') "
                         "WHERE id = %s AND used_at IS NULL", (row[0],))


def listing(conn: psycopg.Connection) -> dict:
    """«Заявки» of an administrator: the waiting ones, oldest first, with the label of their link or the date of the
    invitation a refused join came with. A request that names a uid the server knows says what the server knows of it:
    known author (with the number of records) or removed (with the date), and its name here (known_name: the signature
    proves the uid, never the name the asker typed); proven — the request is signed by an id that is accepted here now,
    else nothing of it is proved. The administrator compares two whole ids: person_id — the one that signed the
    request, accepted_id — the one accepted here for that uid; null — there is none. An accepted request by a link
    holds an invitation too: its role is named, its date is not (read-13 people-0)."""
    from . import key_join
    rows = conn.execute(
        "SELECT a.id, a.name, a.note, a.created_at, l.label, a.address IS NULL, a.uid, "
        "CASE WHEN a.link IS NULL THEN i.created_at END, i.role, "
        "i.created_by, i.member, i.id IS NOT NULL, a.person_id, a.proof FROM access_ask a "
        "LEFT JOIN about_link l ON l.id = a.link LEFT JOIN invitation i ON i.hash = a.code_hash "
        "WHERE a.state = 'waiting' AND a.expires_at > now() ORDER BY a.created_at, a.id").fetchall()
    out = []
    for i, n, note, at, label, hidden, uid, invited, held, maker, device, has_invitation, person_id, proof in rows:
        item = {"id": str(i), "name": n, "note": note, "created_at": at.isoformat(), "link": label,
                "no_address": hidden, "invited_at": invited.isoformat() if invited else None}
        if uid is not None:
            item.update(_known(conn, uid), proven=key_join.still_accepted(conn, uid, person_id, proof),
                        person_id=(keys.parse_signed(json.loads(proof or "{}").get("signed")) or {}).get("id"))
            if has_invitation:
                # the role «Это автор» and «Вернуть» give: the window names it before the click. A signed request by
                # a link holds no invitation yet: the administrator chooses the role
                item["role"] = _held_role(conn, held, maker, device) or "reader"
        out.append(item)
    return {"asks": out}


def _held_role(conn, role, maker, device) -> str | None:
    """The role of a held invitation while its maker may still give it; None — the maker lost that right, and the
    voided role must not come back through the answer of another administrator (read-11)."""
    return role if role is not None and team._issuer_may(conn, maker, role, device) else None


def _known(conn, uid) -> dict:
    """What the server knows of the uid of a request: its name and its accepted id here, removed (the date) or an
    author (the number of records)."""
    name, accepted = conn.execute(
        "SELECT (SELECT name FROM person WHERE uid = %(uid)s), (SELECT id FROM person_key WHERE person = %(uid)s "
        "AND crystal = amemo_main_crystal() AND state = 'bound' AND by <> 'import')", {"uid": uid}).fetchone()
    removed = conn.execute("SELECT removed_at FROM member WHERE person = %s AND removed_at IS NOT NULL", (uid,)
                           ).fetchone()
    return {"uid": str(uid), "known": "removed" if removed else "author", "records": team._authored(conn, uid),
            "removed_at": removed[0].isoformat() if removed else None, "known_name": name, "accepted_id": accepted}


def from_refusal(conn: psycopg.Connection, code_hash: str, uid, name, signed: dict | None = None) -> bool:
    """A join refused for a uid the server knows (an author, a removed member) waits as a request: the link is empty,
    the hash is the one of the invitation, whose code the asker keeps (spec «Доступ», «Заявки», the second road). An
    accepted request without a uid comes back to waiting with it. A declined or closed one stays so: False, and the
    refusal keeps its old line. signed — who signed the join (team._signed). By the id accepted here for this uid: the
    row says so, and a later try without such a signature does not take it back."""
    person_id = signed["id"] if signed is not None and signed["accepted"] else None
    proof = _shown(signed)
    try:
        name = _text(name, "name", NAME_MAX, required=True)
    except AskError:
        name = str(uid)[:8]
    with conn.transaction():
        team._lock(conn)
        row = conn.execute("SELECT state, uid, person_id FROM access_ask WHERE code_hash = %s FOR UPDATE",
                           (code_hash,)).fetchone()
        if row is not None:
            if row[0] == "waiting":
                if row[1] == uid and proof is not None and (person_id is not None or row[2] is None):
                    conn.execute("UPDATE access_ask SET name = %s, person_id = %s, proof = %s WHERE code_hash = %s",
                                 (name, person_id, proof, code_hash))
                return row[1] is None or row[1] == uid
            if row[0] == "yes" and row[1] is None:
                conn.execute("UPDATE access_ask SET state = 'waiting', uid = %s, person_id = %s, proof = %s, "
                             "answered_at = NULL, answered_by = NULL, expires_at = greatest(expires_at, now() + %s) "
                             "WHERE code_hash = %s", (uid, person_id, proof, timedelta(days=DAYS), code_hash))
                return True
            return False
        if waiting_count(conn) >= limits.ASKS:
            return False
        conn.execute("INSERT INTO access_ask (id, code_hash, link, name, uid, person_id, proof, expires_at) "
                     "VALUES (%s, %s, NULL, %s, %s, %s, %s, now() + %s)",
                     (uuid7(), code_hash, name, uid, person_id, proof, timedelta(days=DAYS)))
    return True


def answer(conn: psycopg.Connection, ask_id, body, *, actor, address=None) -> dict:
    """«Принять» (with a role, reader by default) or «Отклонить». Accepting writes an invitation with the hash of the
    request for 30 days; the asker's own amemo then joins with its code. A request that names a known uid is accepted
    only as {as: author} («Это автор», «Принять» of a proven author) or {as: readmit} («Вернуть»): the invitation is
    then for that uid alone, and after a signed request for the id that signed it (team._join_new). {proven: true}:
    the row stood as signed when the button was pressed; its id is not accepted any more — 409 barred, nothing is
    accepted, and the list read again shows the claim."""
    from . import key_join
    body = body if isinstance(body, dict) else {}
    try:
        aid = uuid.UUID(str(ask_id))
    except ValueError:
        raise _gone() from None
    accept = body.get("accept")
    if not isinstance(accept, bool):
        raise AskError("accept: true or false", code="bad_request")
    role = body.get("role") or "reader"
    if role not in ROLES:
        raise AskError("role: reader, member or admin", code="bad_request")
    as_ = body.get("as")
    if as_ not in (None, "author", "readmit"):
        raise AskError("as: author or readmit", code="bad_request")
    with conn.transaction():
        team._lock(conn)
        row = conn.execute("SELECT code_hash, uid, person_id, proof FROM access_ask WHERE id = %s "
                           "AND state = 'waiting' AND expires_at > now() FOR UPDATE", (aid,)).fetchone()
        if row is None:
            raise _gone()
        code_hash, uid, person_id, proof = row
        if not key_join.still_accepted(conn, uid, person_id, proof):
            if accept and body.get("proven") is True:
                raise AskError("the id of this request is not accepted here any more", code="barred", status=409)
            person_id = None                          # the row showed a claim, and the administrator checked it
        if accept and (uid is None) != (as_ is None):
            raise AskError("a request of a known id is answered with as: author or readmit; another one without it",
                           code="bad_request")
        invitation = None
        if accept:
            held = conn.execute("SELECT id, role, created_by, member FROM invitation WHERE hash = %s",
                                (code_hash,)).fetchone()
            if held is not None:                      # a refused join: its invitation now lets this uid in
                invitation, was, maker, device = held
                # the one who answers gives it now (asks-second-3): its maker may have lost the right to invite. Then
                # the role of that maker is not given either, only the one of this answer; and the token the maker
                # used no longer takes the invitation away
                role = None if was is None else _held_role(conn, was, maker, device) or role
                conn.execute("UPDATE invitation SET role = %s, author = %s, ask = %s, created_by = %s, "
                             "by_token = NULL, expires_at = greatest(expires_at, now() + %s) WHERE id = %s",
                             (role, uid, aid, actor, timedelta(days=DAYS), invitation))
            else:
                invitation = uuid7()
                conn.execute("INSERT INTO invitation (id, hash, role, created_by, expires_at, ask, author) "
                             "VALUES (%s, %s, %s, %s, now() + %s, %s, %s)",
                             (invitation, code_hash, role, actor, timedelta(days=DAYS), aid, uid))
        conn.execute("UPDATE access_ask SET state = %s, role = %s, answered_at = now(), answered_by = %s, "
                     "invitation = %s, person_id = %s, proof = NULL WHERE id = %s",
                     ("yes" if accept else "no", role if accept else None, actor, invitation, person_id, aid))
        team._log(conn, "ask_answer", actor=actor, address=address,
                  detail={"ask": str(aid), "accept": accept, **({"role": role} if accept else {}),
                          **({"as": as_} if accept and as_ else {})})
    return {"id": str(aid), "state": "yes" if accept else "no", **({"role": role} if accept else {})}


def reopen(conn: psycopg.Connection, ask_id, *, actor, address=None) -> bool:
    """«Вернуть» of an answer: the request waits again. After «Отказать» — while its 30 days last; after «Впустить» —
    while nobody joined with the invitation: it goes, so the next answer makes it anew with its own role. False — too
    late, nothing is changed. Only for a request without a known uid: another one is answered in the settings."""
    try:
        aid = uuid.UUID(str(ask_id))
    except ValueError:
        raise _gone() from None
    with conn.transaction():
        team._lock(conn)
        row = conn.execute("SELECT state, invitation FROM access_ask WHERE id = %s AND state IN ('yes', 'no') "
                           "AND uid IS NULL AND expires_at > now() FOR UPDATE", (aid,)).fetchone()
        if row is None:
            return False
        if row[0] == "yes" and conn.execute("DELETE FROM invitation WHERE id = %s AND ask = %s AND used_at IS NULL "
                                            "RETURNING id", (row[1], aid)).fetchone() is None:
            return False                              # the person is in already
        conn.execute("UPDATE access_ask SET state = 'waiting', role = NULL, invitation = NULL, answered_at = NULL, "
                     "answered_by = NULL WHERE id = %s", (aid,))
        team._log(conn, "ask_reopen", actor=actor, address=address, detail={"ask": str(aid)})
    return True


def prune(conn: psycopg.Connection) -> int:
    """The hourly sweep of a team server: requests nobody answered in their 30 days, and answered or closed ones after
    30 more days, go (their look then answers 404, which the asker's amemo shows as closed)."""
    if conn.execute("SELECT to_regclass('access_ask')").fetchone()[0] is None:
        return 0
    return conn.execute(
        "DELETE FROM access_ask WHERE (state = 'waiting' AND expires_at < now()) OR (state <> 'waiting' AND "
        "coalesce(answered_at, created_at) < now() - %s)", (timedelta(days=DAYS),)).rowcount


def waiting_count(conn: psycopg.Connection) -> int:
    return conn.execute("SELECT count(*) FROM access_ask WHERE state = 'waiting' AND expires_at > now()").fetchone()[0]


def link_closed(conn: psycopg.Connection, link, keep: bool) -> int:
    """A crystal link closes: its waiting requests close too unless the administrator keeps them."""
    if keep:
        return 0
    return conn.execute("UPDATE access_ask SET state = 'closed', answered_at = now(), proof = NULL "
                        "WHERE link = %s AND state = 'waiting'", (link,)).rowcount


# --- the own amemo ---

def new_code() -> tuple[str, str]:
    """A code made here (256 bits) and the hash the server keeps."""
    code = secrets.token_urlsafe(32)
    return code, team.digest(code)


def due(state: str, created: datetime, checked: datetime | None, now: datetime | None = None) -> datetime:
    """When the answer is asked next: every 5 minutes the first day, then every hour; never after an answer."""
    now = now or datetime.now(timezone.utc)
    if state != "waiting":
        return now + timedelta(days=3650)
    step = timedelta(minutes=5) if now - created < timedelta(days=1) else timedelta(hours=1)
    return (checked or now) + step


def _view(row) -> dict:
    aid, url, crystal, name, link, state, role, created, checked = row
    return {"id": str(aid), "url": url, "crystal": str(crystal) if crystal else None, "name": name, "link": link,
            "state": state, "role": role, "created_at": created.isoformat(),
            "checked_at": checked.isoformat() if checked else None}


COLUMNS = "id, url, crystal, name, link, state, role, created_at, checked_at"


def mine_ask(conn: psycopg.Connection, link, *, agent: str, name=None, note=None, via=None) -> dict:
    """«Попросить»: the page behind the link says whether the server takes requests; the code is made here and only
    its hash leaves. The crystal is connected here already — «Вы уже здесь» (409 member). To a server that names our
    signature set (key_sets) the request goes signed by the own id; it refused the signature — once more without it."""
    from . import api, identity, key_join, remote, sync
    base, secret = api._about_link(link)
    page = remote.outside("POST", f"{base}/api/v1/about/look", {"link": secret})
    if not isinstance(page, dict) or not isinstance(page.get("crystal"), dict):
        raise AskError("the server did not answer with a page", code="bad_answer", status=502)
    if "ask" not in (page.get("features") or []):
        raise AskError("the server is older and takes no requests", code="server_old", status=409)
    crystal = page["crystal"].get("id")
    # a revoked or detached connection keeps its token, but its person is not there any more: they may ask
    if crystal and conn.execute("SELECT 1 FROM remote WHERE crystal::text = %s AND token <> '' "
                                "AND coalesce(sync_state, '') <> ALL(%s)", (crystal, list(sync.STOPPED))).fetchone():
        raise AskError("you are connected to this crystal already", code="member", status=409)
    who = name if isinstance(name, str) and name.strip() else identity.show(conn, agent)["name"]
    # the row with the code is written before the request leaves (asks-pair-6): when the answer is lost, the server may
    # hold the request, and the next press sends the same hash again (the server changes nothing) instead of a new one
    kept = conn.execute("SELECT id, code FROM asked WHERE url = %s AND crystal IS NOT DISTINCT FROM %s "
                        "AND state = 'waiting' AND checked_at IS NULL ORDER BY created_at DESC LIMIT 1",
                        (base, crystal)).fetchone()
    if kept is not None:
        aid, code = kept
    else:
        aid, code = uuid7(), new_code()[0]
        conn.execute("INSERT INTO asked (id, url, crystal, name, link, code, via, next_at) VALUES "
                     "(%s, %s, %s, %s, %s, %s, %s, now() + interval '5 minutes')",
                     (aid, base, crystal, page["crystal"].get("name"), link, code,
                      uuid.UUID(str(via)) if via else None))
    body = {"link": secret, "code_hash": team.digest(code), "name": who,
            **({"note": note} if isinstance(note, str) and note else {})}
    proof = key_join.proof_by_code(conn, agent, server=base, crystal=crystal, code=code, link=secret) \
        if key_join.reads(page) else None
    try:
        _send_ask(f"{base}/api/v1/asks", body, proof)
    except remote.RemoteError as e:
        # a clear refusal: the server holds nothing of a new request. No answer: the row stays, its look says
        if kept is None and e.code not in ("unreachable", "bad_answer") and e.status < 500:
            conn.execute("DELETE FROM asked WHERE id = %s", (aid,))
        raise
    return _view(conn.execute(f"SELECT {COLUMNS} FROM asked WHERE id = %s", (aid,)).fetchone())


def _send_ask(url: str, body: dict, proof: dict | None) -> None:
    """The request with the proof; a server that did not take the proof itself gets it once more without."""
    from . import key_join, remote
    if proof is not None:
        try:
            remote.outside("POST", url, {**body, "proof": proof})
            return
        except remote.RemoteError as e:
            if e.code not in key_join.UNREAD:
                raise
    remote.outside("POST", url, body)


def mine_refused(conn: psycopg.Connection, *, url: str, crystal, name, code: str) -> None:
    """The server keeps a refused join as a request (409 identity_taken with asked): the row with the code of the
    invitation, so the answer is asked like any request and «Подключить» joins with the same code."""
    held = conn.execute("SELECT id FROM asked WHERE code = %s", (code,)).fetchone()
    if held is not None:
        conn.execute("UPDATE asked SET state = 'waiting', role = NULL, next_at = now() + interval '5 minutes' "
                     "WHERE id = %s", (held[0],))
        return
    conn.execute("INSERT INTO asked (id, url, crystal, name, link, code, next_at) VALUES "
                 "(%s, %s, %s, %s, NULL, %s, now() + interval '5 minutes')",
                 (uuid7(), url, uuid.UUID(str(crystal)) if crystal else None, name, code))


def _post(url: str, link, path: str, body: dict) -> dict:
    """POST /asks/<path> of an own request. A row born from a refused join (link NULL) goes by the road of that join
    (remote._request, without a token): the person reached this address with an invitation, and a server in a home or
    office network or on loopback must hear the answer too (asks-second-2). A row made by a crystal link keeps
    remote.outside: that address was never joined."""
    from . import remote
    if link is None:
        return remote._request("POST", f"{remote.base_url(url)}/api/v1/asks/{path}", body=body)
    return remote.outside("POST", f"{url}/api/v1/asks/{path}", body)


def _check(conn, aid, url, code, created, now, link=None) -> str:
    """One question to the server: POST /asks/look; 404 — closed; no answer — still waiting."""
    from . import remote
    state, role = "waiting", None
    try:
        got = _post(url, link, "look", {"code_hash": team.digest(code)})
        state, role = (got.get("state"), got.get("role")) if isinstance(got, dict) else ("waiting", None)
    except remote.RemoteError as e:
        if e.status == 404:
            state = "closed"
    if state not in ("waiting", "yes", "no", "closed"):
        state = "waiting"
    role = role if isinstance(role, str) and role in ROLES else None    # a hostile server sends anything (asks-pair-5)
    conn.execute("UPDATE asked SET state = %s, role = %s, checked_at = now(), next_at = %s WHERE id = %s",
                 (state, role, due(state, created, now, now), aid))
    return state


def mine(conn: psycopg.Connection, *, check: bool = True) -> list[dict]:
    """The own requests; the waiting ones whose time came are asked once (POST /asks/look)."""
    if check:
        now = datetime.now(timezone.utc)
        for aid, url, code, created, link in conn.execute(
                "SELECT id, url, code, created_at, link FROM asked WHERE state = 'waiting' AND next_at <= now() "
                "ORDER BY next_at LIMIT 20").fetchall():
            _check(conn, aid, url, code, created, now, link)
    return [_view(r) for r in conn.execute(f"SELECT {COLUMNS} FROM asked ORDER BY created_at DESC, id")]


def _mine_row(conn, ask_id) -> tuple:
    try:
        aid = uuid.UUID(str(ask_id))
    except ValueError:
        raise _gone() from None
    row = conn.execute("SELECT url, code, state, link FROM asked WHERE id = %s", (aid,)).fetchone()
    if row is None:
        raise _gone()
    return aid, *row


def mine_drop(conn: psycopg.Connection, ask_id) -> None:
    """«Отозвать» a waiting request (the server closes it, when it answers) or «Убрать» an answered one."""
    from . import remote
    aid, url, code, state, link = _mine_row(conn, ask_id)
    if state in ("waiting", "yes"):
        try:
            _post(url, link, "withdraw", {"code_hash": team.digest(code)})
        except remote.RemoteError:
            pass                                     # no connection: the request runs out by itself in 30 days
    conn.execute("DELETE FROM asked WHERE id = %s", (aid,))


def mine_connect(conn: psycopg.Connection, ask_id, *, agent: str, connect) -> dict:
    """«Подключить» after «вас приняли»: the ordinary join with the code kept here; the row goes."""
    aid, url, code, state, link = _mine_row(conn, ask_id)
    if state == "waiting":                           # a click may ask at once, without waiting for the next look
        created = conn.execute("SELECT created_at FROM asked WHERE id = %s", (aid,)).fetchone()[0]
        state = _check(conn, aid, url, code, created, datetime.now(timezone.utc), link)
    if state != "yes":
        raise AskError("the request is not accepted", code="not_accepted", status=409)
    try:
        made = connect(url, code)
    except team.TeamError as e:
        # the id that signed the request is not the one of this computer any more («Новый ключ», declined, closed):
        # this code admits nobody else, so the row is over and the person asks again
        if e.extra.get("reason") == "other_id":
            conn.execute("UPDATE asked SET state = 'closed', role = NULL WHERE id = %s", (aid,))
        raise
    conn.execute("DELETE FROM asked WHERE id = %s", (aid,))
    return made
