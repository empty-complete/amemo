"""The page of a crystal, links to it, neighbours and the owner (spec «Кристаллы», «Страница кристалла», «Соседи и
ссылка на кристалл»; net-8).

On the server: what the crystal is about, its topics, the number of records, its owner and its neighbours; a link
shows the page to a stranger (only what the administrator chose, the number rounded to two digits). There are no links
until an administrator makes one. A neighbour is only an introduction: servers never talk to each other, every
connection to a neighbour is a person's own (amemo/remote.py, outside()).

In the own amemo: the page of a connected crystal is kept in remote.about; it is read again when the hash in the
state of the server changed, or by a click (fresh).
"""
from __future__ import annotations

import hashlib
import json
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.types.json import Jsonb

from . import crystals, limits, team
from .ids import uuid7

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
    row = conn.execute("SELECT about, topics, counted, owner, updated_at FROM crystal_about WHERE crystal = %s",
                       (crystal,)).fetchone()
    return {"about": row[0], "topics": list(row[1] or []), "counted": row[2], "owner": row[3],
            "updated_at": row[4]} if row else {"about": None, "topics": [], "counted": None, "owner": None,
                                               "updated_at": None}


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


def _owner(conn, uid) -> dict | None:
    if uid is None:
        return None
    row = conn.execute("SELECT uid, name FROM person WHERE uid = %s", (uid,)).fetchone()
    return {"uid": str(row[0]), "name": row[1], "id": None} if row else None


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


def page_hash(crystal, name: str, row: dict) -> str:
    """16 characters of the hash of the page without the exact number: GET /sync/state carries it."""
    doc = {"crystal": str(crystal), "name": name, "about": row["about"], "chosen": row["topics"],
           "owner": str(row["owner"]) if row["owner"] else None}
    return hashlib.sha256(json.dumps(doc, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


def state_hash(conn) -> str | None:
    """The field about of GET /sync/state; None before the server has a crystal."""
    try:
        crystal, name = _crystal(conn)
    except AboutError:
        return None
    return page_hash(crystal, name, _row(conn, crystal))


def page(conn: psycopg.Connection, *, agent: bool = False) -> dict:
    """The page of a reader or member: what it is about, topics, the exact number, the owner; neighbours — not for an
    agent token (it reads the page only)."""
    crystal, name = _crystal(conn)
    row = _row(conn, crystal)
    counted = _count(conn, crystal, row["counted"])
    out = {"crystal": {"id": str(crystal), "name": name}, "about": row["about"], "chosen": row["topics"],
           "topics": _topics(row["topics"], counted), "records": counted["records"],
           "counted_at": counted["at"], "owner": _owner(conn, row["owner"]), "moved": None,
           "hash": page_hash(crystal, name, row)}
    if not agent:
        out["neighbours"] = neighbours(conn)
    return out


def _round2(n: int) -> int:
    """The number for a stranger: two significant digits («около 410»)."""
    if n < 100:
        return n
    digits = len(str(n)) - 2
    return round(n, -digits)


def _public(conn, crystal, name: str, row: dict, counted: dict | None) -> dict:
    from . import sync_docs
    return {"crystal": {"id": str(crystal), "name": name}, "about": row["about"], "topics": list(row["topics"]),
            "records": _round2((counted or {}).get("records") or 0), "moved": None,
            "features": list(sync_docs.FEATURES), "key_sets": []}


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
        raise AboutError(f"about: a text up to {ABOUT_MAX} characters", code="bad_request")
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
    return [{"id": str(i), "label": label, "created_at": at.isoformat(), "closed_at": closed and closed.isoformat()}
            for i, label, at, closed in conn.execute(
                "SELECT id, label, created_at, closed_at FROM about_link ORDER BY created_at DESC, id")]


def link_create(conn: psycopg.Connection, label=None, *, actor, address=None) -> dict:
    """«Создать ссылку»: the code is shown once, only its hash stays."""
    from . import names
    if label is not None and (not isinstance(label, str) or len(label) > LABEL_MAX):
        raise AboutError(f"label: up to {LABEL_MAX} characters", code="bad_request")
    if conn.execute("SELECT count(*) FROM about_link WHERE closed_at IS NULL").fetchone()[0] >= limits.ABOUT_LINKS:
        raise AboutError(f"at most {limits.ABOUT_LINKS} open links", code="too_many", status=429)
    code = secrets.token_urlsafe(24)
    lid = uuid7()
    conn.execute("INSERT INTO about_link (id, hash, label, created_by) VALUES (%s, %s, %s, %s)",
                 (lid, _hash(code), names.plain(label) if label else None, actor))
    team._log(conn, "link_create", actor=actor, address=address, detail={"link": str(lid)})
    return {"id": str(lid), "code": code, "label": label}


def link_close(conn: psycopg.Connection, link_id, *, actor, address=None) -> None:
    from . import asks

    lid = _uuid(link_id, "link")
    with conn.transaction():                          # its waiting requests close with it (asks-pair-3)
        n = conn.execute("UPDATE about_link SET closed_at = now() WHERE id = %s AND closed_at IS NULL",
                         (lid,)).rowcount
        if not n:
            raise AboutError("no open link with this id", code="not_found", status=404)
        asks.link_closed(conn, lid, keep=False)
        team._log(conn, "link_close", actor=actor, address=address, detail={"link": str(lid)})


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
        raise AboutError("url: an https address is required", code="bad_request")
    if not isinstance(link_, str) or not 0 < len(link_) <= 400:
        raise AboutError("link: the crystal link is required", code="bad_request")
    crystal = _uuid(body.get("crystal"), "crystal")
    own, _ = _crystal(conn)
    if crystal == own:
        raise AboutError("this is the crystal itself", code="bad_request")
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


def set_owner(conn: psycopg.Connection, uid, *, actor, address=None) -> dict:
    """«Назначить владельцем»: only an acting administrator becomes the owner."""
    person = _uuid(uid, "uid")
    if conn.execute("SELECT 1 FROM member WHERE person = %s AND role = 'admin' AND removed_at IS NULL",
                    (person,)).fetchone() is None:
        raise AboutError("only an acting administrator becomes the owner", code="not_admin", status=409)
    crystal, _ = _crystal(conn)
    conn.execute("INSERT INTO crystal_about (crystal, owner, updated_at, updated_by) VALUES (%s, %s, now(), %s) "
                 "ON CONFLICT (crystal) DO UPDATE SET owner = EXCLUDED.owner, updated_at = now(), "
                 "updated_by = EXCLUDED.updated_by", (crystal, person, actor))
    team._log(conn, "owner_change", actor=actor, person=person, address=address)
    return page(conn)


# --- the own amemo ---

def kept(conn: psycopg.Connection, crystal_id) -> dict:
    """The page of a crystal as it is kept here: the page of a connected crystal from remote.about, or one built
    from the copy (name, number of records, frequent tags) when the server has no about."""
    cid = _uuid(crystal_id, "crystal")
    row = conn.execute("SELECT r.about, r.url, cr.name, r.role, r.sync FROM crystal cr LEFT JOIN remote r "
                       "ON r.crystal = cr.id WHERE cr.id = %s", (cid,)).fetchone()
    if row is None:
        raise AboutError(f"no crystal {cid}", code="crystal_not_found", status=404)
    stored, url, name, role, synced = row
    brief = synced is False                          # «кратко» (net-9): connected, no copy here
    if stored:
        return {**stored, "role": role, "url": url, "kept": True, "brief": brief}
    records = conn.execute("SELECT count(*) FROM atom WHERE crystal = %s AND status NOT IN "
                           "('rejected', 'retracted', 'superseded')", (cid,)).fetchone()[0]
    tags = [{"name": t, "tag": t, "n": n} for t, n in conn.execute(
        "SELECT t, count(*) FROM atom a JOIN atom_current c ON c.atom_id = a.id, "
        "jsonb_array_elements_text(coalesce(c.payload->'tags', '[]')) t WHERE a.crystal = %s "
        "GROUP BY t ORDER BY count(*) DESC, t LIMIT %s", (cid, TOPICS_MAX))]
    return {"crystal": {"id": str(cid), "name": name}, "about": None, "chosen": [], "topics": tags,
            "records": records, "counted_at": None, "owner": None, "moved": None, "hash": None, "role": role,
            "url": url, "kept": True, "fetched_at": None, "brief": brief}


def store(conn: psycopg.Connection, crystal_id, fetched: dict) -> dict:
    """Keep the page a server sent (remote.about), with the time it was read; names pass names.plain first."""
    from . import names
    clean = dict(fetched)
    for key in ("about",):
        if isinstance(clean.get(key), str):
            clean[key] = names.plain(clean[key])
    if isinstance(clean.get("crystal"), dict) and isinstance(clean["crystal"].get("name"), str):
        clean["crystal"] = {**clean["crystal"], "name": names.plain(clean["crystal"]["name"])}
    clean["fetched_at"] = datetime.now(timezone.utc).isoformat()
    conn.execute("UPDATE remote SET about = %s WHERE crystal = %s", (Jsonb(clean), _uuid(crystal_id, "crystal")))
    return clean
