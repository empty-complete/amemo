"""The page of a crystal, links to it, neighbours and the owner (spec «Кристаллы», «Страница кристалла», «Соседи и
ссылка на кристалл»; net-8).

On the server: what the crystal is about, its topics, the number of records, its owner and its neighbours; a link
shows the page to a stranger (only what the administrator chose, the number rounded to two digits). There are no links
until an administrator makes one. A neighbour is only an introduction: servers never talk to each other, every
connection to a neighbour is a person's own (amemo/remote.py, outside()).

In the own amemo: the page of a connected crystal is kept in remote.about; it is read again when the hash in the
state of the server changed, or by a click (fresh).

A change of the owner is signed by the former one (a20): the rules and who can do what stand in amemo/owner_chain.py.
"""
from __future__ import annotations

import hashlib
import json
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import NamedTuple

import psycopg
from psycopg.types.json import Jsonb

from . import crystals, limits, owner_chain, team
from .ids import uuid7
from .owner_chain import AHEAD, moment

TOPICS_MAX = 20
ABOUT_MAX = 500
LABEL_MAX = 80


class AboutError(ValueError):
    def __init__(self, message: str, *, code: str, status: int = 400):
        super().__init__(message)
        self.code, self.status = code, status


def _crystal(conn) -> tuple[uuid.UUID, str]:
    row = conn.execute("SELECT id, name FROM crystal WHERE id = %s", (crystals.main_id(conn),)).fetchone()
    if row is None:
        raise AboutError("the server has no crystal yet", code="not_initialised", status=409)
    return row[0], row[1]


def _row(conn, crystal) -> dict:
    row = conn.execute("SELECT about, topics, counted, owner, updated_at, moved_n FROM crystal_about "
                       "WHERE crystal = %s", (crystal,)).fetchone()
    return {"about": row[0], "topics": list(row[1] or []), "counted": row[2], "owner": row[3], "updated_at": row[4],
            "moved_n": row[5]} if row else {"about": None, "topics": [], "counted": None, "owner": None,
                                            "updated_at": None, "moved_n": None}


def _count(conn, crystal, stored: dict | None) -> dict:
    """The number of records and the frequent topics, counted at most once an hour: one request counts, the others get
    the former numbers (the row lock makes the second wait, then it sees the fresh count)."""
    now = datetime.now(timezone.utc)
    if stored and stored.get("at"):
        try:
            at = datetime.fromisoformat(stored["at"])
        except ValueError:
            at = None
        if at is not None and now - at < timedelta(seconds=limits.ABOUT_COUNT_EVERY):
            return stored
    conn.execute("INSERT INTO crystal_about (crystal) VALUES (%s) ON CONFLICT DO NOTHING", (crystal,))
    locked = conn.execute("SELECT counted FROM crystal_about WHERE crystal = %s FOR UPDATE", (crystal,)).fetchone()
    if locked and locked[0] and locked[0] != stored:
        return locked[0]
    live = "a.status NOT IN ('rejected', 'retracted', 'superseded')"
    records = conn.execute(f"SELECT count(*) FROM atom a WHERE a.crystal = %s AND {live}", (crystal,)).fetchone()[0]
    tags = [{"tag": t, "n": n} for t, n in conn.execute(
        f"SELECT t, count(*) FROM atom a JOIN atom_current c ON c.atom_id = a.id, "
        f"jsonb_array_elements_text(coalesce(c.payload->'tags', '[]')) t WHERE a.crystal = %s AND {live} "
        f"GROUP BY t ORDER BY count(*) DESC, t LIMIT %s", (crystal, TOPICS_MAX))]
    folders = [{"folder": f, "n": n} for f, n in conn.execute(
        f"SELECT split_part(a.folder, '/', 1), count(*) FROM atom a WHERE a.crystal = %s AND a.folder IS NOT NULL "
        f"AND a.folder <> '' AND {live} GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT %s", (crystal, TOPICS_MAX))]
    counted = {"records": records, "topics": tags, "folders": folders, "at": now.isoformat()}
    conn.execute("UPDATE crystal_about SET counted = %s WHERE crystal = %s", (Jsonb(counted), crystal))
    return counted


def _owner(conn, uid, crystal=None) -> dict | None:
    """The owner of the page: uid, name and the id of the owner's private key here (net-17: every amemo remembers it
    on the first read and checks a statement of a new address by it), with its public key."""
    if uid is None:
        return None
    row = conn.execute("SELECT uid, name FROM person WHERE uid = %s", (uid,)).fetchone()
    if row is None:
        return None
    id_, public = _owner_key(conn, uid, crystal)
    return {"uid": str(row[0]), "name": row[1], "id": id_, **({"public": public} if public else {})}


def _owner_key(conn, uid, crystal) -> tuple[str | None, str | None]:
    """(id, public base64url) of the owner's bound private key on this server, or (None, None)."""
    if crystal is None or conn.execute("SELECT to_regclass('person_key')").fetchone()[0] is None:
        return None, None
    row = conn.execute("SELECT k.id, p.public FROM person_key k LEFT JOIN key_public p ON p.id = k.id "
                       "WHERE k.person = %s AND k.crystal = %s AND k.state = 'bound' ORDER BY k.since DESC LIMIT 1",
                       (uid, crystal)).fetchone()
    if row is None:
        return None, None
    from . import keys
    return row[0], keys.b64url(bytes(row[1])) if row[1] is not None else None


def _topics(chosen: list[str], counted: dict) -> list[dict]:
    """The topics of a member's page: the chosen ones first, then the frequent tags and the top folders, with counts."""
    out, seen = [], set()
    tags = {t["tag"]: t["n"] for t in counted.get("topics") or []}
    folders = {f["folder"]: f["n"] for f in counted.get("folders") or []}
    for name in chosen:
        if name in tags:
            out.append({"name": name, "tag": name, "n": tags[name]})
        elif name in folders:
            out.append({"name": name, "folder": name, "n": folders[name]})
        else:
            out.append({"name": name, "tag": name, "n": 0})
        seen.add(name)
    for t, n in tags.items():
        if t not in seen:
            out.append({"name": t, "tag": t, "n": n})
            seen.add(t)
    for f, n in folders.items():
        if f not in seen:
            out.append({"name": f, "folder": f, "n": n})
            seen.add(f)
    return out[:TOPICS_MAX * 2]


def owner_steps(conn, crystal) -> list[dict]:
    """The signed changes of the owner {signed, sig, public}, the last owner_chain.STEPS_MAX, oldest first."""
    from . import keys
    rows = conn.execute("SELECT s.signed, s.sig, p.public FROM crystal_owner_step s "
                        "JOIN key_public p ON p.id = s.from_id WHERE s.crystal = %s ORDER BY s.n DESC LIMIT %s",
                        (crystal, owner_chain.STEPS_MAX)).fetchall()
    return [{"signed": signed, "sig": keys.b64url(bytes(sig)), "public": keys.b64url(bytes(public))}
            for signed, sig, public in reversed(rows)]


def _former(conn, crystal, owner) -> list[tuple]:
    """The owners before this one, the earliest first: (uid, name, id, able). id is the one they had as the owner, the
    one the members' amemo may remember; able — it is still theirs, and they are an administrator, so they can sign
    the change now. Who never had a key as the owner is nobody's remembered owner and is not listed."""
    return conn.execute(
        "SELECT o.person, p.name, k.id, coalesce(k.state = 'bound' AND m.role = 'admin' AND m.removed_at IS NULL, "
        "false) FROM (SELECT person, max(id) AS last FROM access_log WHERE action = 'owner_change' GROUP BY person) o "
        "JOIN person p ON p.uid = o.person LEFT JOIN member m ON m.person = o.person "
        "JOIN LATERAL (SELECT w.id, w.state FROM person_key w WHERE w.person = o.person AND w.crystal = %s "
        "AND w.state IN ('bound', 'replaced') AND w.seen <= (SELECT min(l.at) FROM access_log l "
        "WHERE l.action = 'owner_change' AND l.id > o.last) ORDER BY w.seen DESC LIMIT 1) k ON true "
        "WHERE o.person <> %s ORDER BY o.last", (crystal, owner)).fetchall()


def _chain(conn, crystal, owner: dict | None) -> dict:
    """What the page says of the chain of owners, nothing for a crystal without one: n — the number of the last step;
    handover {uid, name, id, able} — the former owner whose members no signed step leads to the present one. Of several
    first one who can still sign it, before those who handed over with a signature already the ones who did not, and of
    them the earliest: the most members remember them. When they have signed, the next one is named."""
    if owner is None:
        return {}
    steps = [{"id": a, "to": b, "n": n} for a, b, n in conn.execute(
        "SELECT from_id, to_id, n FROM crystal_owner_step WHERE crystal = %s", (crystal,))]
    out: dict = {"n": max(s["n"] for s in steps)} if steps else {}
    if owner["id"] is not None:
        open_ = [f for f in _former(conn, crystal, uuid.UUID(owner["uid"]))
                 if owner_chain.walk(steps, f[2])[0] != owner["id"]]
        if open_:
            uid, name, id_, able = min(open_, key=lambda f: (not f[3], owner_chain.walk(steps, f[2])[0] != f[2]))
            out["handover"] = {"uid": str(uid), "name": name, "id": id_, "able": able}
    return out


def page_hash(crystal, name: str, row: dict, owner: dict | None = None, near: list[dict] | None = None,
              chain: dict | None = None) -> str:
    """16 characters of the hash of the page without the numbers and the frequent topics: GET /sync/state carries it,
    and a member reads the page again only when it changed. So every other part belongs here: the name and the id of
    the owner, the chain of owners, the statement of a new address, the neighbours. A part the crystal does not have
    adds nothing: its hash stays the one of 0.1.0a19."""
    doc = {"crystal": str(crystal), "name": name, "about": row["about"], "chosen": row["topics"],
           "owner": str(row["owner"]) if row["owner"] else None}
    if owner:
        doc["owner_name"], doc["owner_id"] = owner["name"], owner["id"]
    if row["moved_n"] is not None:
        doc["moved"] = row["moved_n"]
    if near:
        doc["neighbours"] = [n["id"] for n in near]          # a changed neighbour is a new row with its own id
    if chain:
        doc["owners"] = chain
    return hashlib.sha256(json.dumps(doc, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


def state_hash(conn) -> str | None:
    """The field about of GET /sync/state; None before the server has a crystal."""
    try:
        crystal, name = _crystal(conn)
    except AboutError:
        return None
    row = _row(conn, crystal)
    owner = _owner(conn, row["owner"], crystal)
    return page_hash(crystal, name, row, owner, neighbours(conn), _chain(conn, crystal, owner))


def page(conn: psycopg.Connection, *, agent: bool = False) -> dict:
    """The page of a reader or member: what it is about, topics, the exact number, the owner; neighbours and the signed
    changes of the owner — not for an agent token (it reads the page only)."""
    crystal, name = _crystal(conn)
    row = _row(conn, crystal)
    counted = _count(conn, crystal, row["counted"])
    owner, near = _owner(conn, row["owner"], crystal), neighbours(conn)
    chain = _chain(conn, crystal, owner)
    out = {"crystal": {"id": str(crystal), "name": name}, "about": row["about"], "chosen": row["topics"],
           "topics": _topics(row["topics"], counted), "records": counted["records"],
           "counted_at": counted["at"], "owner": owner, "moved": moved_get(conn),
           "hash": page_hash(crystal, name, row, owner, near, chain)}
    if not agent:
        out["neighbours"] = near
        if "n" in chain:
            out["owners"] = owner_steps(conn, crystal)
        if "handover" in chain:
            out["handover"] = chain["handover"]
    return out


def _round2(n: int) -> int:
    """The number for a stranger: two significant digits («около 410»)."""
    if n < 100:
        return n
    digits = len(str(n)) - 2
    return round(n, -digits)


def _public(conn, crystal, name: str, row: dict, counted: dict | None) -> dict:
    from . import key_join, sync_docs
    return {"crystal": {"id": str(crystal), "name": name}, "about": row["about"], "topics": list(row["topics"]),
            "records": _round2((counted or {}).get("records") or 0), "moved": moved_get(conn),
            "features": list(sync_docs.FEATURES), "key_sets": key_join.key_sets()}


def _hash(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def link(conn: psycopg.Connection, secret: str) -> tuple[uuid.UUID, str | None] | None:
    """An open link by its code: (id, label), or None (for «Доступ»: a request by a link names it)."""
    if not isinstance(secret, str) or not 8 <= len(secret) <= 200:
        return None
    row = conn.execute("SELECT id, label FROM about_link WHERE hash = %s AND closed_at IS NULL",
                       (_hash(secret),)).fetchone()
    return (row[0], row[1]) if row else None


def look(conn: psycopg.Connection, secret) -> dict | None:
    """The page a person with the link sees, or None: without a link, with a wrong or a closed one the answer and the
    number of statements are the same (the page is built every time)."""
    crystal, name = _crystal(conn)
    # a code that cannot be one asks the base too: the number of statements must not tell it from a wrong one
    found = link(conn, secret if isinstance(secret, str) and 8 <= len(secret) <= 200 else "-" * 32)
    row = _row(conn, crystal)
    out = _public(conn, crystal, name, row, row["counted"])
    return out if found is not None else None


def put(conn: psycopg.Connection, about, topics, *, actor, address=None) -> dict:
    """«Изменить»: what it is about (up to 500 characters) and the chosen topics (up to 20)."""
    from . import names
    if about is not None and (not isinstance(about, str) or len(about) > ABOUT_MAX):
        raise AboutError(f"about: a text up to {ABOUT_MAX} characters",
                         code="too_long" if isinstance(about, str) else "bad_request")
    if not isinstance(topics, list) or len(topics) > TOPICS_MAX or not all(
            isinstance(t, str) and 0 < len(t) <= 200 for t in topics):
        raise AboutError(f"topics: up to {TOPICS_MAX} names", code="bad_request")
    about = names.plain(about) if about else None
    topics = list(dict.fromkeys(names.plain(t) for t in topics))
    crystal, _ = _crystal(conn)
    conn.execute("INSERT INTO crystal_about (crystal, about, topics, updated_at, updated_by) VALUES "
                 "(%s, %s, %s, now(), %s) ON CONFLICT (crystal) DO UPDATE SET about = EXCLUDED.about, "
                 "topics = EXCLUDED.topics, updated_at = now(), updated_by = EXCLUDED.updated_by",
                 (crystal, about, topics, actor))
    team._log(conn, "about_change", actor=actor, address=address)
    return page(conn)


def links(conn: psycopg.Connection) -> list[dict]:
    """The links; asks — how many requests by it wait (closing it asks «Оставить» or «Закрыть», net-14)."""
    return [{"id": str(i), "label": label, "created_at": at.isoformat(), "closed_at": closed and closed.isoformat(),
             "asks": asks} for i, label, at, closed, asks in conn.execute(
                "SELECT l.id, l.label, l.created_at, l.closed_at, (SELECT count(*) FROM access_ask a WHERE a.link = l.id "
                "AND a.state = 'waiting' AND a.expires_at > now()) FROM about_link l ORDER BY l.created_at DESC, l.id")]


def link_create(conn: psycopg.Connection, label=None, *, actor, address=None) -> dict:
    """«Создать ссылку»: the code is shown once, only its hash stays."""
    from . import names
    if label is not None and (not isinstance(label, str) or len(label) > LABEL_MAX):
        raise AboutError(f"label: up to {LABEL_MAX} characters",
                         code="too_long" if isinstance(label, str) else "bad_request")
    if conn.execute("SELECT count(*) FROM about_link WHERE closed_at IS NULL").fetchone()[0] >= limits.ABOUT_LINKS:
        raise AboutError(f"at most {limits.ABOUT_LINKS} open links", code="too_many", status=429)
    code = secrets.token_urlsafe(24)
    lid = uuid7()
    conn.execute("INSERT INTO about_link (id, hash, label, created_by) VALUES (%s, %s, %s, %s)",
                 (lid, _hash(code), names.plain(label) if label else None, actor))
    team._log(conn, "link_create", actor=actor, address=address, detail={"link": str(lid)})
    return {"id": str(lid), "code": code, "label": label}


def link_close(conn: psycopg.Connection, link_id, *, actor, address=None, keep: bool = False) -> None:
    """«Закрыть»: the link and, unless the administrator keeps them («Оставить»), its waiting requests."""
    from . import asks

    lid = _uuid(link_id, "link")
    with conn.transaction():                          # its waiting requests close with it (asks-pair-3)
        n = conn.execute("UPDATE about_link SET closed_at = now() WHERE id = %s AND closed_at IS NULL",
                         (lid,)).rowcount
        if not n:
            raise AboutError("no open link with this id", code="not_found", status=404)
        closed = asks.link_closed(conn, lid, keep=keep)
        team._log(conn, "link_close", actor=actor, address=address,
                  detail={"link": str(lid), **({"asks_kept": True} if keep else {"asks_closed": closed})})


def _uuid(value, what: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except ValueError:
        raise AboutError(f"{what}: a UUID is required", code="bad_request") from None


def neighbours(conn: psycopg.Connection) -> list[dict]:
    return [{"id": str(r[0]), "crystal": str(r[1]), "url": r[2], "link": r[3], "name": r[4], "about": r[5],
             "topics": list(r[6] or []), "records": r[7]} for r in conn.execute(
        "SELECT id, crystal, url, link, name, about, topics, records FROM neighbour WHERE removed_at IS NULL "
        "ORDER BY added_at, id")]


def neighbour_add(conn: psycopg.Connection, body: dict, *, actor, address=None) -> dict:
    """«Добавить»: a neighbour from the page its link showed (the own amemo read it with remote.outside()); the
    server stores only what it was given and never asks the neighbour itself."""
    from . import names
    if not isinstance(body, dict):
        raise AboutError("body: an object is required", code="bad_request")
    url, link_ = body.get("url"), body.get("link")
    if not isinstance(url, str) or not url.startswith("https://") or len(url) > 400:
        raise AboutError("url: an https address is required", code="bad_address")
    if not isinstance(link_, str) or not 0 < len(link_) <= 400:
        raise AboutError("link: the crystal link is required", code="bad_request")
    crystal = _uuid(body.get("crystal"), "crystal")
    own, _ = _crystal(conn)
    if crystal == own:
        raise AboutError("this is the crystal itself", code="crystal_itself")
    if conn.execute("SELECT count(*) FROM neighbour WHERE removed_at IS NULL").fetchone()[0] >= limits.NEIGHBOURS:
        raise AboutError(f"at most {limits.NEIGHBOURS} neighbours", code="too_many", status=429)
    topics = [names.plain(t) for t in body.get("topics") or [] if isinstance(t, str)][:TOPICS_MAX]
    records = body.get("records") if isinstance(body.get("records"), int) else None
    name = names.plain(body["name"])[:LABEL_MAX] if isinstance(body.get("name"), str) else None
    about = names.plain(body["about"])[:ABOUT_MAX] if isinstance(body.get("about"), str) else None
    nid = uuid7()
    conn.execute("UPDATE neighbour SET removed_at = now() WHERE crystal = %s AND removed_at IS NULL", (crystal,))
    conn.execute("INSERT INTO neighbour (id, crystal, url, link, name, about, topics, records, added_by) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                 (nid, crystal, url, link_, name, about, topics, records, actor))
    team._log(conn, "neighbour_add", actor=actor, address=address, detail={"neighbour": str(nid)})
    return next(n for n in neighbours(conn) if n["id"] == str(nid))


def neighbour_remove(conn: psycopg.Connection, nid, *, actor, address=None) -> None:
    n = conn.execute("UPDATE neighbour SET removed_at = now() WHERE id = %s AND removed_at IS NULL",
                     (_uuid(nid, "neighbour"),)).rowcount
    if not n:
        raise AboutError("no neighbour with this id", code="not_found", status=404)
    team._log(conn, "neighbour_remove", actor=actor, address=address, detail={"neighbour": str(nid)})


def set_owner(conn: psycopg.Connection, uid, *, actor, address=None, handover=None) -> dict:
    """«Назначить владельцем»: only an acting administrator becomes the owner. handover — the same change signed by
    the present owner {signed, sig, public} (owner_chain), or by a former one for a change made before without a
    signature: uid is the owner already, only the step is added. A signature that does not fit changes nothing."""
    person = _uuid(uid, "uid")
    if conn.execute("SELECT 1 FROM member WHERE person = %s AND role = 'admin' AND removed_at IS NULL",
                    (person,)).fetchone() is None:
        raise AboutError("only an acting administrator becomes the owner", code="not_admin", status=409)
    crystal, _ = _crystal(conn)
    with conn.transaction():
        row = conn.execute("SELECT owner FROM crystal_about WHERE crystal = %s FOR UPDATE", (crystal,)).fetchone()
        before, detail = row[0] if row else None, None
        if handover is not None:
            detail = {"n": _take_step(conn, crystal, handover, before=before, to=person)}
        if handover is None or before != person:
            conn.execute("INSERT INTO crystal_about (crystal, owner, updated_at, updated_by) VALUES "
                         "(%s, %s, now(), %s) ON CONFLICT (crystal) DO UPDATE SET owner = EXCLUDED.owner, "
                         "updated_at = now(), updated_by = EXCLUDED.updated_by", (crystal, person, actor))
            team._log(conn, "owner_change", actor=actor, person=person, address=address, detail=detail)
        else:
            team._log(conn, "owner_sign", actor=actor, person=person, address=address, detail=detail)
    return page(conn)


def _take_step(conn, crystal, envelope, *, before, to) -> int:
    """Keep one signed step to the person `to`; its number. Signed by anyone but the owner of now or, when `to` is the
    owner already, a former one — not_owner; another id of `to` or a number taken meanwhile — changed."""
    from . import keys
    try:
        claim = owner_chain.step(envelope, crystal)
    except owner_chain.StepRefused as e:
        raise AboutError(str(e), code=e.code, status=e.status) from None
    may = [f[2] for f in _former(conn, crystal, to) if f[3]] if before == to else [_owner_key(conn, before, crystal)[0]]
    if claim["id"] not in may:
        raise AboutError("the hand-over is not signed by the owner", code="not_owner", status=403)
    last = conn.execute("SELECT max(n) FROM crystal_owner_step WHERE crystal = %s", (crystal,)).fetchone()[0]
    if claim["to"] != _owner_key(conn, to, crystal)[0] or claim["n"] <= (last or 0):
        raise AboutError("the id of the new owner or the chain changed meanwhile", code="changed", status=409)
    conn.execute("INSERT INTO key_public (id, set, public) VALUES (%s, %s, %s) ON CONFLICT (id) DO NOTHING",
                 (claim["id"], keys.SET, keys.unb64url(envelope["public"])))
    conn.execute("INSERT INTO crystal_owner_step (crystal, n, from_id, to_id, signed, sig) VALUES "
                 "(%s, %s, %s, %s, %s, %s)", (crystal, claim["n"], claim["id"], claim["to"], envelope["signed"],
                                              keys.unb64url(envelope["sig"])))
    return claim["n"]


# --- the crystal moved (spec «Кристаллы», «Кристалл переехал»; net-17) ---

MOVED_MAX = 4096


def judge_moved(envelope, *, owner_id: str | None, crystal, moved_n: int | None, url: str | None = None,
                former=()) -> dict:
    """The claim of a statement `crystal` {crystal, url, was, n, id}, or AboutError: signed by the owner's id (its
    public key comes with it and must give that id), fits, names this crystal (or it in was), n greater than the
    known one and not ahead of its time, an https address (equal to the pasted one when given), dated no later than
    tomorrow. former — what the owners before left valid (owner_chain): the one statement each of them named in the
    step to the next owner."""
    from . import keys
    from .remote import base_url
    if not isinstance(envelope, dict) or not all(isinstance(envelope.get(k), str) for k in ("signed", "sig",
                                                                                           "public")) \
            or sum(len(envelope[k]) for k in ("signed", "sig", "public")) > MOVED_MAX * 6:
        raise AboutError("moved: {signed, sig, public} is required", code="bad_request")
    if not owner_id:
        raise AboutError("the id of the owner is not known here", code="owner_unknown", status=409)
    try:
        public = keys.unb64url(envelope["public"])
        signer = keys.key_id(public)
        if signer != owner_id and signer not in {f["id"] for f in former}:
            raise AboutError("the statement is not signed by the owner", code="not_owner", status=403)
    except keys.KeyProblem:
        raise AboutError("public: not a key", code="bad_request") from None
    if keys.check({"signed": envelope["signed"], "sig": envelope["sig"]}, "crystal", public) != keys.FITS:
        raise AboutError("the signature of the statement does not fit", code="bad_signature", status=403)
    claim = keys.parse_signed(envelope["signed"]) or {}
    if claim.get("id") != signer:
        raise AboutError("the statement names another owner", code="not_owner", status=403)
    if signer != owner_id and not owner_chain.stands(former, claim, envelope["signed"]):
        raise AboutError("the owner changed before this statement", code="not_owner", status=403)
    if str(crystal) not in (claim.get("crystal"), claim.get("was")):
        raise AboutError("the statement is about another crystal", code="other_crystal", status=409)
    at = moment(claim)
    if at is None or at > datetime.now(timezone.utc) + AHEAD:
        raise AboutError("the statement is dated in the future", code="clock", status=409)
    if not 1 <= claim["n"] <= owner_chain.latest(at) + 1:
        # a larger number would not fit the integer column moved_n (read-6 live-moved-6), and the next owner could not
        # number a statement above it
        raise AboutError("n: from 1 and not ahead of its time", code="bad_request")
    if moved_n is not None and claim["n"] <= moved_n:
        raise AboutError("an older statement", code="moved_old", status=409)
    try:
        address = base_url(claim["url"])
    except Exception:                              # noqa: BLE001 — any address amemo would not connect to
        address = None
    if not address or not address.startswith("https://") or address != claim["url"].rstrip("/"):
        raise AboutError("url: an https address is required", code="bad_address")
    if url is not None and base_url(url) != address:
        raise AboutError("the statement names another address", code="other_address", status=409)
    return {**claim, "url": address}


def moved_put(conn: psycopg.Connection, envelope, *, actor, address=None) -> dict:
    """PUT /about/moved: the owner's signed new address; kept when it fits, the n grows."""
    crystal, _ = _crystal(conn)
    row = conn.execute("SELECT owner, moved_n FROM crystal_about WHERE crystal = %s FOR UPDATE",
                       (crystal,)).fetchone()
    owner = row[0] if row else None
    if owner is None:
        raise AboutError("the crystal has no owner", code="owner_unknown", status=409)
    owner_id, _ = _owner_key(conn, owner, crystal)
    claim = judge_moved(envelope, owner_id=owner_id, crystal=crystal, moved_n=row[1])
    from . import keys
    conn.execute("INSERT INTO key_public (id, set, public) VALUES (%s, %s, %s) ON CONFLICT (id) DO NOTHING",
                 (owner_id, keys.SET, keys.unb64url(envelope["public"])))
    conn.execute("UPDATE crystal_about SET moved_signed = %s, moved_sig = %s, moved_n = %s, updated_at = now(), "
                 "updated_by = %s WHERE crystal = %s",
                 (envelope["signed"], keys.unb64url(envelope["sig"]), claim["n"], actor, crystal))
    team._log(conn, "moved_put", actor=actor, address=address, detail={"n": claim["n"]})
    return moved_get(conn) or {}


def moved_get(conn: psycopg.Connection) -> dict | None:
    """The kept statement {signed, sig, public} or None (GET /about/moved answers 404)."""
    try:
        crystal, _ = _crystal(conn)
    except AboutError:
        return None
    row = conn.execute("SELECT a.moved_signed, a.moved_sig, a.owner FROM crystal_about a WHERE a.crystal = %s",
                       (crystal,)).fetchone()
    if row is None or row[0] is None or row[1] is None:
        return None
    from . import keys
    claim = keys.parse_signed(row[0]) or {}
    public = conn.execute("SELECT public FROM key_public WHERE id = %s", (claim.get("id"),)).fetchone()
    if public is None:
        return None
    return {"signed": row[0], "sig": keys.b64url(bytes(row[1])), "public": keys.b64url(bytes(public[0]))}


def moved_open(conn: psycopg.Connection) -> dict | None:
    """GET /about/moved: the statement with the signed changes of the owner (owners), so a member who remembers an
    earlier one can check it; as many of the newest as a small answer holds (limits.OUTSIDE_MAX)."""
    out = moved_get(conn)
    if out is None:
        return None
    crystal, _ = _crystal(conn)
    steps = owner_chain.fitting(owner_steps(conn, crystal), limits.OUTSIDE_MAX - MOVED_MAX * 4)
    return {**out, **({"owners": steps} if steps else {})}


# --- the own amemo ---

def kept(conn: psycopg.Connection, crystal_id) -> dict:
    """The page of a crystal as it is kept here: the page of a connected crystal from remote.about, or one built
    from the copy (name, number of records, frequent tags) when the server has no about. owner_id — the remembered id
    of the owner, never the page's word: only that one signs a new address the members accept. handover — a change of
    the owner nobody signed, with mine (the former owner is this person) and to (owner_to: the id to sign it for here;
    None — it cannot be signed here)."""
    cid = _uuid(crystal_id, "crystal")
    from .far import BRIEF
    row = conn.execute(f"SELECT r.about, r.url, cr.name, r.role, r.id IS NOT NULL AND {BRIEF}, "
                       "coalesce(r.owner_id, cr.mirror->>'owner_id'), r.member FROM crystal cr "
                       "LEFT JOIN remote r ON r.crystal = cr.id WHERE cr.id = %s", (cid,)).fetchone()
    if row is None:
        raise AboutError(f"no crystal {cid}", code="crystal_not_found", status=404)
    # «кратко» (net-9): connected, no copy here; disconnected is not
    stored, url, name, role, brief, owner_id, member = row
    if stored:
        page_ = {k: v for k, v in stored.items() if k not in ("owners", "handover")}
        waits = stored.get("handover")
        if isinstance(waits, dict) and isinstance(waits.get("uid"), str):
            able, owner = waits.get("able") is True, stored.get("owner")
            uid = owner.get("uid") if isinstance(owner, dict) else None
            page_["handover"] = {"uid": waits["uid"], "name": waits.get("name"), "able": able,
                                 "mine": waits["uid"] == str(member),
                                 "to": owner_to(conn, cid, uid)[0] if able and uid else None}
        return {**page_, "role": role, "url": url, "kept": True, "brief": brief, "owner_id": owner_id}
    records = conn.execute("SELECT count(*) FROM atom WHERE crystal = %s AND status NOT IN "
                           "('rejected', 'retracted', 'superseded')", (cid,)).fetchone()[0]
    tags = [{"name": t, "tag": t, "n": n} for t, n in conn.execute(
        "SELECT t, count(*) FROM atom a JOIN atom_current c ON c.atom_id = a.id, "
        "jsonb_array_elements_text(coalesce(c.payload->'tags', '[]')) t WHERE a.crystal = %s "
        "GROUP BY t ORDER BY count(*) DESC, t LIMIT %s", (cid, TOPICS_MAX))]
    return {"crystal": {"id": str(cid), "name": name}, "about": None, "chosen": [], "topics": tags,
            "records": records, "counted_at": None, "owner": None, "moved": None, "hash": None, "role": role,
            "url": url, "kept": True, "fetched_at": None, "brief": brief, "owner_id": owner_id}


def store(conn: psycopg.Connection, crystal_id, fetched: dict) -> dict:
    """Keep the page a server sent (remote.about), with the time it was read; names pass names.plain first."""
    from . import names
    clean = dict(fetched)
    for key in ("about",):
        if isinstance(clean.get(key), str):
            clean[key] = names.plain(clean[key])
    for key in ("crystal", "handover"):
        if isinstance(clean.get(key), dict) and isinstance(clean[key].get("name"), str):
            clean[key] = {**clean[key], "name": names.plain(clean[key]["name"])}
    clean["fetched_at"] = datetime.now(timezone.utc).isoformat()
    cid = _uuid(crystal_id, "crystal")
    # a statement pasted by the person (moved_seen) stays until a page of the server replaces the whole value
    seen = conn.execute("SELECT about->'moved_seen' FROM remote WHERE crystal = %s", (cid,)).fetchone()
    if seen and seen[0] is not None and "moved_seen" not in clean:
        clean["moved_seen"] = seen[0]
    conn.execute("UPDATE remote SET about = %s WHERE crystal = %s", (Jsonb(clean), cid))
    # the id of the owner is remembered from the first page that names it (net-17): a statement of a new address is
    # checked by it. A later page never replaces it — a seized server could otherwise name its own id and lead the
    # members away; only a step the remembered owner signed leads on (a20, owner_chain). It travels in the crystal row
    # (a backup keeps it)
    known = _remembered(conn, cid)
    if known is not None:
        owner = clean.get("owner") if isinstance(clean.get("owner"), dict) else {}
        from . import keys
        if known.owner_id is not None:
            _keep_owner(conn, cid, _followed(known, cid, clean.get("owners")))
        elif keys.valid_id(owner.get("id")):
            n, former = owner_chain.behind(clean.get("owners"), owner_id=owner["id"], crystal=cid)
            _keep_owner(conn, cid, known._replace(owner_id=owner["id"], owner_n=n, former=former))
    return clean


# --- the crystal moved, in the own amemo (net-17) ---

GO_FROM_PASTED = ("offline", "revoked", "other_server", "history_changed", "format_newer", "detached")


class Known(NamedTuple):
    """What this amemo remembers of a connected crystal. owner_id, owner_n and former — the owner it follows, the
    number of the last step it took and what the owners before left valid (owner_chain); said — the text of the last
    statement of a new address signed on this computer."""
    url: str
    owner_id: str | None
    about: dict | None
    state: str | None
    moved_n: int | None
    brief: bool
    owner_n: int
    former: list[dict]
    said: str | None


def _remembered(conn, cid) -> Known | None:
    from .far import BRIEF
    row = conn.execute("SELECT r.url, coalesce(r.owner_id, cr.mirror->>'owner_id'), r.about, r.sync_state, "
                       f"(cr.mirror->>'moved_n')::int, {BRIEF}, coalesce((cr.mirror->>'owner_n')::int, 0), "
                       "coalesce(cr.mirror->'former', '[]'::jsonb), cr.mirror->>'said' FROM remote r "
                       "JOIN crystal cr ON cr.id = r.crystal WHERE r.crystal = %s", (cid,)).fetchone()
    return Known(*row) if row else None


def _followed(known: Known, cid, steps) -> Known:
    """known after the signed changes of the owner a page or a statement brought (owner_chain.follow)."""
    if known.owner_id is None or not steps:
        return known
    owner_id, n, left = owner_chain.follow(steps, owner_id=known.owner_id, crystal=cid, n=known.owner_n)
    return known._replace(owner_id=owner_id, owner_n=n, former=[*known.former, *left][-owner_chain.STEPS_MAX:])


def _keep_owner(conn, cid, known: Known) -> None:
    """The remembered owner of the connection and of the crystal row, both at once; nothing when they are the same."""
    chain = {"owner_n": known.owner_n, "former": known.former} if known.owner_n or known.former else {}
    with conn.transaction():
        conn.execute("UPDATE remote SET owner_id = %s WHERE crystal = %s AND owner_id IS DISTINCT FROM %s",
                     (known.owner_id, cid, known.owner_id))
        conn.execute("UPDATE crystal SET mirror = mirror || %(new)s WHERE id = %(c)s AND NOT mirror @> %(new)s",
                     {"new": Jsonb({"owner_id": known.owner_id, **chain}), "c": cid})


def _judged(known: Known, cid, envelope, url: str | None = None) -> dict:
    return judge_moved(envelope, owner_id=known.owner_id, crystal=cid, moved_n=known.moved_n, url=url,
                       former=known.former)


def _newest(known: Known, claim: dict) -> tuple[bool, int]:
    """The order of the checked statements: the one of the present owner first, then the greater number."""
    return claim["id"] == known.owner_id, claim["n"]


def moved(conn: psycopg.Connection, crystal_id) -> dict | None:
    """The checked new address of a connected crystal, or None: a statement signed by the remembered id of the
    owner (judge_moved). From its own server it counts at once; a pasted one (POST …/moved) only while the exchange
    with the former address stands or has no connection — a crystal kept in brief has none at all. Of the two the
    later one counts (_newest). Nothing moves here: «Перейти» is the person's press."""
    from .remote import base_url
    cid = _uuid(crystal_id, "crystal")
    known = _remembered(conn, cid)
    if known is None:
        return None
    kept_page = known.about or {}
    found = []
    for source, env in (("server", kept_page.get("moved")), ("pasted", kept_page.get("moved_seen"))):
        if not isinstance(env, dict):
            continue
        if source == "pasted" and known.state not in GO_FROM_PASTED and not known.brief:
            continue
        try:
            claim = _judged(known, cid, env)
        except AboutError:
            continue
        found.append((claim, source))
    if not found:
        return None
    claim, source = max(found, key=lambda one: _newest(known, one[0]))
    if known.url and base_url(known.url) == claim["url"]:
        # already at the new address: this statement is done, and an earlier one leads nowhere
        conn.execute("UPDATE crystal SET mirror = coalesce(mirror, '{}'::jsonb) || jsonb_build_object('moved_n', "
                     "%s::int) WHERE id = %s", (claim["n"], cid))
        return None
    from urllib.parse import urlsplit
    return {"url": claim["url"], "host": urlsplit(claim["url"]).netloc, "n": claim["n"], "from": source}


def _pasted(text) -> dict:
    """The text under «Заявление» (moved_sign) as the envelope {signed, sig, public}."""
    from .remote import parse_json
    if isinstance(text, str) and len(text) <= MOVED_MAX * 7:
        try:
            env = parse_json(text.strip().encode())
        except ValueError:
            env = None
        if isinstance(env, dict):
            return env
    raise AboutError("statement: the text of the owner's statement is required", code="bad_statement")


def moved_look(conn: psycopg.Connection, crystal_id, url=None, statement=None) -> dict | None:
    """POST /crystals/{id}/moved {url} or {statement}: the person pasted a new address — its statement is read there
    (no token goes out) — or the statement itself, which asks nobody. It is kept when it is checked. Answer: moved()
    after it."""
    from . import remote
    cid = _uuid(crystal_id, "crystal")
    if statement is not None:
        if url is not None:
            raise AboutError("url or statement: one of them", code="bad_request")
        return _look(conn, cid, _pasted(statement))
    if not isinstance(url, str) or len(url) > 400:
        raise AboutError("url: an https address is required", code="bad_address")
    try:
        base = remote.base_url(url)
    except Exception:                              # noqa: BLE001
        raise AboutError("url: an https address is required", code="bad_address") from None
    if not base.startswith("https://"):
        raise AboutError("url: an https address is required", code="bad_address")
    _connected(conn, cid)                          # a crystal without a connection asks nobody
    return _look(conn, cid, remote.outside("GET", f"{base}/api/v1/about/moved"), base)


def _connected(conn, cid) -> Known:
    known = _remembered(conn, cid)
    if known is None:
        raise AboutError(f"no connected crystal {cid}", code="crystal_not_found", status=404)
    return known


def _look(conn, cid, env, base: str | None = None) -> dict | None:
    """Judge a statement from outside, after the changes of the owner that came with it, and keep it when it fits. A
    later one kept from an earlier paste stays."""
    known = _followed(_connected(conn, cid), cid, env.get("owners") if isinstance(env, dict) else None)
    claim = _judged(known, cid, env, base)
    _keep_owner(conn, cid, known)
    try:
        if _newest(known, _judged(known, cid, (known.about or {}).get("moved_seen"))) > _newest(known, claim):
            return moved(conn, cid)
    except AboutError:
        pass
    conn.execute("UPDATE remote SET about = coalesce(about, '{}'::jsonb) || jsonb_build_object('moved_seen', %s::jsonb) "
                 "WHERE crystal = %s", (Jsonb({k: env[k] for k in ("signed", "sig", "public")}), cid))
    return moved(conn, cid)


def moved_sign(conn: psycopg.Connection, crystal_id, url, secret: bytes) -> dict:
    """«Подписать»: the owner signs {crystal, url, n, id} with the private key of this amemo. The envelope with the
    public key is the statement; the caller puts it on the server and shows it for «Скопировать»."""
    from . import keys, remote
    cid = _uuid(crystal_id, "crystal")
    if not isinstance(url, str) or len(url) > 400:
        raise AboutError("url: an https address is required", code="bad_address")
    try:
        base = remote.base_url(url)
    except Exception:                              # noqa: BLE001
        raise AboutError("url: an https address is required", code="bad_address") from None
    if not base.startswith("https://"):
        raise AboutError("url: an https address is required", code="bad_address")
    known = _connected(conn, cid)
    pair = _owner_pair(conn, known, secret)
    env = keys.sign_claim(pair, {"what": "crystal", "at": _now(), "crystal": str(cid), "url": base,
                                 "n": _next_n(known), "id": pair.id()})
    # remembered here even when the server does not answer: the step to the next owner names this very text
    conn.execute("UPDATE crystal SET mirror = mirror || jsonb_build_object('said', %s::text) WHERE id = %s",
                 (env["signed"], cid))
    return {**env, "public": keys.b64url(pair.public())}


def statement_text(conn: psycopg.Connection, crystal_id, envelope: dict) -> str:
    """The text under «Заявление»: the statement with the signed changes of the owner, the newest as far as the field
    of an amemo 0.1.0a19 takes them (_pasted)."""
    def text(value) -> str:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    page_ = _connected(conn, _uuid(crystal_id, "crystal")).about or {}
    steps = owner_chain.fitting(page_.get("owners"), MOVED_MAX * 7 - len(text({**envelope, "owners": []})))
    return text({**envelope, **({"owners": steps} if steps else {})})


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _owner_pair(conn, known: Known, secret: bytes, *, late: bool = False):
    """The private key of this amemo, only when its id is the owner the members remember; late — or the former one
    whose change waits for its signature (_late)."""
    from . import keyfile, keys
    pair = keys.derive(secret, "identity")
    own = keyfile._own(conn)
    if own is None or pair.id() != own[0]:
        raise AboutError("this is not your key here", code="not_own", status=409)
    if known.owner_id != own[0] and not (late and _late(known, own[0])):
        raise AboutError("only the owner signs this", code="not_owner", status=403)
    return pair


def _next_n(known: Known) -> int:
    """The number of the next statement or step of this owner (owner_chain.next_n)."""
    from . import keys
    page_ = known.about or {}
    steps = page_.get("owners")
    shown = [page_.get("moved"), page_.get("moved_seen"), *(steps if isinstance(steps, list) else [])]
    heard = [(keys.parse_signed(env.get("signed")) or {}).get("n") for env in shown if isinstance(env, dict)]
    return owner_chain.next_n([known.moved_n, known.owner_n, (keys.parse_signed(known.said) or {}).get("n")], heard)


# --- the change of the owner, signed in the own amemo (a20, owner_chain) ---

def _late(known: Known, own: str) -> bool:
    """The page names the key of this computer as the former owner whose change waits for a signature. This amemo may
    follow another owner itself (it never took their key, or went on already): the step leads those who remember it."""
    waits = (known.about or {}).get("handover")
    return isinstance(waits, dict) and waits.get("id") == own


def owner_to(conn: psycopg.Connection, crystal_id, uid) -> tuple[str | None, str | None]:
    """(to, new) of a hand-over to this person. to — the id it may name: the one this amemo knows itself and shows in
    «Люди», never the word of a page or of an exchange (person_keys.proven). new — the id a server says is theirs now,
    not proven here: nothing is signed for it. Both None — nothing to sign here: the key of this computer is neither
    the owner's nor of the former one who signs late, the owner on the page is a third person, or no id of the new
    owner is known yet."""
    from . import keyfile, person_keys
    cid = _uuid(crystal_id, "crystal")
    known, own = _remembered(conn, cid), keyfile._own(conn)
    owner = (known.about or {}).get("owner") if known else None
    if known is None or own is None or not isinstance(owner, dict):
        return None, None
    given = owner.get("uid") == str(uid)                   # the change is made already, only its signature is missing
    if not (given and _late(known, own[0])) and (known.owner_id != own[0] or not (given or owner.get("id") == own[0])):
        return None, None
    id_, sure = person_keys.proven(conn, uid, cid)
    if id_ is None or id_ == own[0]:
        return None, None
    return (id_, None) if sure else (None, id_)


def owner_step(conn: psycopg.Connection, crystal_id, to: str, secret: bytes) -> dict:
    """The step to the next owner {signed, sig, public}, signed by the owner, or late by a former one (_late). It names
    the last statement of a new address the signer made: of all of theirs only that one counts afterwards."""
    from . import keys
    cid = _uuid(crystal_id, "crystal")
    known = _connected(conn, cid)
    pair = _owner_pair(conn, known, secret, late=True)
    page_, mine = known.about or {}, [known.said] if known.said else []
    for env in (page_.get("moved"), page_.get("moved_seen")):
        if isinstance(env, dict) and keys.check(env, "crystal", pair.public()) == keys.FITS:
            mine.append(env["signed"])
    claim, at = {"what": "owner", "crystal": str(cid), "id": pair.id(), "to": to, "n": _next_n(known)}, _now()
    said = [(keys.parse_signed(text) or {}, text) for text in mine]
    said = [one for one in said if one[0].get("id") == pair.id() and one[0].get("crystal") == str(cid)]
    if said:
        last, text = max(said, key=lambda one: one[0]["n"])
        claim["moved"] = owner_chain.digest(text)
        # another computer of this owner may run a little ahead: the step is not dated before the statement it names
        at = max(at, last["at"], key=lambda one: moment({"at": one}) or datetime.min.replace(tzinfo=timezone.utc))
    env = keys.sign_claim(pair, {**claim, "at": at})
    return {**env, "public": keys.b64url(pair.public())}
