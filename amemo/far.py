"""«Кратко»: a cloud crystal kept without its copy (spec «Кристаллы», «Кратко»; net-9).

A crystal in brief is a connection with remote.sync = false: the token and the crystal row stay, no record is copied.
It is never asked in the background: every function here is the click of a person that names what goes out. What a
person opened is kept as a page (far_page, at most FAR_PAGES per crystal and FAR_PAGE_MAX bytes each); a page is not a
record — it is in no search, map, hint, chat or backup.

Requests: the list of a topic GET /api/v1/records?tag=…|folder=…&cursor=…, a record GET /api/v1/records/atm:<wire>,
a search GET /api/v1/search?q=…&quiet=1&limit=20 (at most FAR_SEARCH_AT_ONCE crystals at once, each FAR_SEARCH_WAIT
seconds), a file GET /api/v1/sync/objects/<digest>. All go with the token of this computer through sync.forward or its
transport; an answer larger than FAR_ANSWER_MAX is «Нет связи», a file may be as large as the server takes.

No exchange carries what else such a server must get — the closing of a lost computer, the key, the own card and its
removal: it leaves with a press of the person (bring).
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

from . import canon, limits, private

# fields of a server's record view that a page does not keep (spec: «без open_items, usefulness, merge, distinct,
# versions»)
PAGE_DROPS = ("open_items", "usefulness", "merge", "distinct", "versions")
LIST_LIMIT = 50
# «кратко» in SQL (alias r): connected without a copy. A disconnected crystal (remote.remove, adopt: token '',
# sync_state detached) is not brief: nothing is asked of its server any more (far-2)
BRIEF = "NOT r.sync AND r.token <> '' AND r.sync_state IS DISTINCT FROM 'detached'"


class FarError(ValueError):
    def __init__(self, message: str, *, code: str = "bad_request", status: int = 400, **extra):
        super().__init__(message)
        self.code, self.status, self.extra = code, status, extra


def _uuid(value, what: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except (TypeError, ValueError):
        raise FarError(f"{what}: a UUID is required") from None


def brief(conn: psycopg.Connection, crystal_id):
    """The connection of a crystal kept in brief; any other crystal is refused (a full one is read from its copy)."""
    from . import sync
    remote = sync.by_crystal(conn, _uuid(crystal_id, "crystal"))
    if remote is None:
        raise FarError("this crystal is not connected to a cloud server", code="crystal_not_found", status=404)
    if remote.sync:
        raise FarError("this crystal is kept in full: its records are here", code="kept_in_full", status=409)
    if not conn.execute(f"SELECT {BRIEF} FROM remote r WHERE r.id = %s", (remote.id,)).fetchone()[0]:
        raise FarError("this crystal is disconnected from its cloud server", code="crystal_not_found", status=404)
    return remote


def _failure(e) -> str:
    """The state a failed request leaves: closed (access withdrawn), gone (no such record there) or no_connection."""
    status = getattr(e, "status", None)
    if status in (401, 403) or getattr(e, "state", None) == "revoked":
        return "closed"
    if status in (404, 410):
        return "gone"
    return "no_connection"


def _way(conn, remote, seconds: float):
    """The transport of a crystal in brief, waiting at most seconds for an answer."""
    from . import sync
    return sync.within(sync.transport_for(conn, remote.name), seconds)


STATE_EVERY, STATE_AGAIN = 600.0, 60.0      # s: a click reads the state of a server at most so often; after a failure
ASKED: dict[tuple, float] = {}              # (crystal, own id) → not before this time.monotonic()


def bring(conn: psycopg.Connection, remote, transport=None, *, now: bool = False, card: bool = False) -> None:
    """What waits for the server of a crystal in brief leaves with a press of the person, before the request of that
    press. With any press: the closing of a lost computer («ждёт связи») and the statements of the key, for which the
    state of the server is read at most once in STATE_EVERY (now — this press reads it anyway). Only with a press of
    the card itself (card): the own card, its new version or its removal. No answer — all of it stays waiting, the next
    press repeats it, and the request of the press goes on."""
    from . import keyfile, people_net, person_keys, sync
    if not conn.execute(f"SELECT {BRIEF} FROM remote r WHERE r.id = %s", (remote.id,)).fetchone()[0]:
        return                                  # kept in full: the exchange does it; disconnected: nothing is sent
    transport = transport or _way(conn, remote, limits.FAR_SEARCH_WAIT)
    try:
        person_keys.retry_closing(conn, remote, transport)
        own = keyfile._own(conn)
        mark = (str(remote.crystal), own[0] if own else None)
        keyed = person_keys.HOME[0] is not None and person_keys._owner(conn, remote) is not None
        if not card and not (keyed and (now or time.monotonic() >= ASKED.get(mark, 0.0))):
            return
        ASKED[mark] = time.monotonic() + STATE_AGAIN
        state = sync.server_state(transport)
        if remote.base is not None and str(state.get("base")) != str(remote.base):
            return                              # another base at this address: neither the key nor the card goes there
        ASKED[mark] = time.monotonic() + STATE_EVERY
        sync.remember_features(conn, remote.crystal, state)
        person_keys.send(conn, remote, transport, state)
        people_net.in_brief(conn, remote, transport, state, card=card)
    except Exception as e:                       # noqa: BLE001 — it stays waiting; the request of the press goes on
        logging.getLogger("amemo.far").info("nothing is brought to %s: %s: %s", remote.name, type(e).__name__, e)


def _ask(conn, remote, path: str, params: dict | None, *, agent: str):
    from . import sync
    bring(conn, remote)
    answer = sync.forward(conn, remote, "GET", path, None, agent=agent, params=params,
                          transport=_way(conn, remote, limits.FAR_DEADLINE))
    if len(json.dumps(answer, ensure_ascii=False).encode()) > limits.FAR_ANSWER_MAX:
        raise sync.SyncError("the answer of the server is too large", code="page_too_large", state="offline")
    return answer


# --- the list of a topic ---

def records(conn: psycopg.Connection, crystal_id, *, agent: str, tag=None, folder=None, cursor=None) -> dict:
    """«ножи · 38»: a page of the list of a topic, from the server. No connection or access closed — a state, no
    list; nothing is kept."""
    from . import sync
    remote = brief(conn, crystal_id)
    params = {"limit": LIST_LIMIT}
    for name, value in (("tag", tag), ("folder", folder), ("cursor", cursor)):
        if value not in (None, ""):
            if not isinstance(value, str) or len(value) > 500:
                raise FarError(f"{name}: a string of at most 500 characters")
            params[name] = value
    try:
        page = _ask(conn, remote, "/api/v1/records", params, agent=agent)
    except sync.SyncError as e:
        return {"items": [], "next_cursor": None, "total": None, "state": _failure(e)}
    items = [{"wire": i["ref"].split(":", 1)[1], "label": i.get("label"), "kind": i.get("kind"),
              "recorded_at": i.get("recorded_at") or i.get("updated_at")}
             for i in page.get("items") or [] if isinstance(i, dict) and isinstance(i.get("ref"), str)
             and i["ref"].startswith("atm:")]
    return {"items": items, "next_cursor": page.get("next_cursor"), "total": page.get("total"), "state": "fresh"}


# --- a record and its kept page ---

def _kept(conn, crystal: uuid.UUID, wire: uuid.UUID):
    return conn.execute("SELECT page, opened_at FROM far_page WHERE crystal = %s AND wire = %s",
                        (crystal, wire)).fetchone()


def _own_of(conn, crystal: uuid.UUID, wire: uuid.UUID) -> str | None:
    """The own version of this record of the crystal (a live own record paired by (crystal, wire))."""
    from .versions import store
    row = conn.execute("SELECT p.mine FROM version_pair p JOIN atom a ON a.id = p.mine WHERE p.crystal = %s AND "
                       "p.wire = %s AND p.different IS NULL AND a.status = ANY(%s) ORDER BY p.created_at LIMIT 1",
                       (crystal, wire, list(store.LIVE))).fetchone()
    return f"atm:{row[0]}" if row else None


def keep_page(conn: psycopg.Connection, crystal: uuid.UUID, wire: uuid.UUID, page: dict) -> bool:
    """Keep an opened page; the oldest beyond FAR_PAGES goes. A page larger than FAR_PAGE_MAX is shown, not kept."""
    if len(json.dumps(page, ensure_ascii=False).encode()) > limits.FAR_PAGE_MAX:
        return False
    revision = page.get("revision_id")
    label = _plain((page.get("payload") or {}).get("label"))
    conn.execute("INSERT INTO far_page (crystal, wire, revision, label, page, opened_at) VALUES (%s, %s, %s, %s, %s, "
                 "now()) ON CONFLICT (crystal, wire) DO UPDATE SET revision = EXCLUDED.revision, label = "
                 "EXCLUDED.label, page = EXCLUDED.page, opened_at = now()",
                 (crystal, wire, _safe_uuid(revision), label, Jsonb(page)))
    conn.execute("DELETE FROM far_page WHERE crystal = %s AND wire IN (SELECT wire FROM far_page WHERE crystal = %s "
                 "ORDER BY opened_at DESC, wire OFFSET %s)", (crystal, crystal, limits.FAR_PAGES))
    return True


def _plain(value) -> str | None:
    """A label as one string: a text, or the slot of the current language of a {ru, en} text."""
    from . import lang
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        for key in (lang.current(), "ru", "en", *value):
            if isinstance(value.get(key), str):
                return value[key]
    return None


def _safe_uuid(value):
    try:
        return uuid.UUID(str(value)) if value else None
    except ValueError:
        return None


def record(conn: psycopg.Connection, crystal_id, wire, *, agent: str, kept_only: bool = False) -> dict:
    """A record of a crystal in brief: from the server, its page kept; kept_only — only the kept page. A failed
    request shows the kept page with its state (no_connection, gone, closed) or, never opened, the state alone."""
    from . import crystals, sync
    from .versions import view
    remote = brief(conn, crystal_id)
    wire = _uuid(wire, "wire")
    own = _own_of(conn, remote.crystal, wire)
    main = crystals.main_id(conn)
    # «Своя версия» writes into the main personal crystal: who reads it and not this crystal is named first (far-4)
    exposes = view.exposure(conn, main, remote.crystal, agent=agent) if main else {"chats": [], "catalyst": False}
    state = "kept"
    if not kept_only:
        try:
            page = _ask(conn, remote, f"/api/v1/records/atm:{wire}", None, agent=agent)
        except sync.SyncError as e:
            state = _failure(e)
        else:
            page = {k: v for k, v in page.items() if k not in PAGE_DROPS}
            kept = keep_page(conn, remote.crystal, wire, page)
            return {"crystal": _crystal(conn, remote), "wire": str(wire), "page": page, "state": "fresh",
                    "kept": kept, "opened_at": datetime.now(timezone.utc).isoformat(), "own": own, "exposes": exposes}
    row = _kept(conn, remote.crystal, wire)
    return {"crystal": _crystal(conn, remote), "wire": str(wire), "page": row[0] if row else None, "state": state,
            "kept": row is not None, "opened_at": row[1].isoformat() if row else None, "own": own,
            "exposes": exposes}


def _crystal(conn, remote) -> dict:
    name = conn.execute("SELECT name FROM crystal WHERE id = %s", (remote.crystal,)).fetchone()
    return {"id": str(remote.crystal), "name": name[0] if name else remote.name}


def recent(conn: psycopg.Connection, crystal_id, *, limit: int = 20) -> dict:
    """«Недавние»: the kept pages, newest first; no request."""
    remote = brief(conn, crystal_id)
    rows = conn.execute("SELECT wire, label, opened_at FROM far_page WHERE crystal = %s ORDER BY opened_at DESC, wire "
                        "LIMIT %s", (remote.crystal, max(1, min(int(limit), limits.FAR_PAGES)))).fetchall()
    return {"items": [{"wire": str(w), "label": label, "opened_at": at.isoformat()} for w, label, at in rows]}


def forget(conn: psycopg.Connection, crystal) -> int:
    """Remove the kept pages of a crystal (it is kept in full now, or disconnected)."""
    return conn.execute("DELETE FROM far_page WHERE crystal = %s", (crystal,)).rowcount


def object_way(conn: psycopg.Connection, crystal_id, digest: str):
    """The way to a file of a crystal in brief: (transport, sha256:<64 hex>). The digest is 64 hex or sha256:<64 hex>."""
    remote = brief(conn, crystal_id)
    hexed = digest[7:] if isinstance(digest, str) and digest.startswith("sha256:") else digest
    if not isinstance(hexed, str) or len(hexed) != 64 or any(c not in "0123456789abcdef" for c in hexed):
        raise FarError("digest: sha256:<64 hex> is required")
    return _way(conn, remote, limits.FAR_DEADLINE), f"sha256:{hexed}"


def object_file(transport, digest: str) -> Path:
    """A file of a source or of a note, from the server and not kept here: a temporary file, which the caller removes
    after the answer. As large as the server takes (sync.UPLOAD_MAX), never in memory and without a connection to the
    base; a body whose sha256 is another is refused."""
    from . import sync, view_cache

    fd, name = tempfile.mkstemp(prefix="amemo-far-")
    os.close(fd)
    part = Path(name)
    try:
        try:
            transport.download(f"/api/v1/sync/objects/{digest}", part, sync.UPLOAD_MAX)
        except sync.SyncError as e:
            if e.code == "too_large":
                raise FarError("the file is too large to open from here", code="too_large", status=413) from None
            if e.state == "offline":
                raise FarError(f"no connection: {e}", code="needs_connection", status=409) from None
            raise FarError("the server does not give this file", code="not_found", status=404) from None
        except OSError as e:                     # TransportError: no connection
            raise FarError(f"no connection: {e}", code="needs_connection", status=409) from None
        if view_cache.digest_of(part) != digest:
            raise FarError("the server gave another file", code="not_found", status=404)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    return part


# --- the own version from a page ---

def _here(conn, crystal: uuid.UUID, ref_id: str) -> str | None:
    """Where a reference of the page points here: the own version of that record of the crystal, else the row here
    with that wire id (a full crystal folded with it), else nothing."""
    try:
        wire = uuid.UUID(ref_id)
    except ValueError:
        return None
    own = _own_of(conn, crystal, wire)
    if own:
        return own.split(":", 1)[1]
    row = conn.execute("SELECT id FROM atom WHERE (id = %s OR origin = %s) AND status NOT IN ('rejected', "
                       "'retracted') ORDER BY id LIMIT 1", (wire, wire)).fetchone()
    return str(row[0]) if row else None


def _file_here(conn, ref) -> bool:
    if not isinstance(ref, str) or not ref.startswith("obj:"):
        return False
    try:
        oid = uuid.UUID(ref.split(":", 1)[1])
    except ValueError:
        return False
    return conn.execute("SELECT 1 FROM object WHERE id = %s", (oid,)).fetchone() is not None


def own_body(conn: psycopg.Connection, crystal: uuid.UUID, payload: dict) -> tuple[dict, int, int]:
    """The text an own version takes from a page, and what it leaves out: (body, links, sources). A reference to a
    record of the crystal goes to its own version or its row here, else it is not taken; a source or attachment whose
    file is not here is not taken. References inside the text stay text."""
    body = json.loads(json.dumps(payload))
    links = sources = 0

    def point(ref):
        nonlocal links
        if not isinstance(ref, str):
            return ref
        m = canon.CANON_REF.fullmatch(ref)
        if m is None or m.group(1) == "obj":
            return ref
        here = _here(conn, crystal, m.group(2))
        if here is None:
            links += 1
            return None
        return f"{m.group(1)}:{here}"

    for name in ("about", "derived_from"):
        if isinstance(body.get(name), list):
            body[name] = [r for r in (point(x) for x in body[name]) if r is not None]
            if not body[name]:
                body.pop(name)
    for name in ("edition_of",):
        if name in body:
            body[name] = point(body[name])
            if body[name] is None:
                body.pop(name)
    scope = body.get("scope")
    if isinstance(scope, dict) and "project" in scope:
        scope["project"] = point(scope["project"])
        if scope["project"] is None:
            scope.pop("project")
    kept_sources = []
    for src in body.get("sources") or []:
        if isinstance(src, dict) and src.get("object") is not None and not _file_here(conn, src.get("object")):
            sources += 1
            continue
        if isinstance(src, dict) and "edition" in src:
            src["edition"] = point(src["edition"])
            if src["edition"] is None:
                src.pop("edition")
        kept_sources.append(src)
    if kept_sources:
        body["sources"] = kept_sources
    else:
        body.pop("sources", None)
    if isinstance(body.get("attachments"), list):
        kept = [a for a in body["attachments"] if isinstance(a, dict) and _file_here(conn, a.get("object"))]
        sources += len(body["attachments"]) - len(kept)
        body["attachments"] = kept
        if not kept:
            body.pop("attachments")
    for sym in (((body.get("content") or {}).get("formula") or {}).get("symbols") or []):
        if isinstance(sym, dict) and "term" in sym:
            sym["term"] = point(sym["term"])
            if sym["term"] is None:
                sym.pop("term")
    return body, links, sources


def own(conn: psycopg.Connection, crystal_id, wire, *, agent: str, target=None, sure=False, objects=None) -> dict:
    """«Своя версия» of a record in brief, from its kept page: with something left out and no sure — 409 left_out
    with the numbers (nothing written); the own record and its pair (mine, crystal, wire, cloud NULL, found own)."""
    from .versions import actions
    if not isinstance(sure, bool):
        raise FarError("sure: true or false")
    remote = brief(conn, crystal_id)
    wire = _uuid(wire, "wire")
    row = _kept(conn, remote.crystal, wire)
    if row is None:
        raise FarError("open the record first: its page is not kept here", code="not_opened", status=409)
    page = row[0]
    payload = page.get("payload")
    if not isinstance(payload, dict):
        raise FarError("the kept page has no text", code="not_opened", status=409)
    existing = _own_of(conn, remote.crystal, wire)
    if existing:
        return {"ref": existing, "created": False}
    body, links, sources = own_body(conn, remote.crystal, payload)
    if (links or sources) and not sure:
        raise FarError(f"left out: links {links}, sources {sources}", code="left_out", status=409,
                       links=links, sources=sources)
    return actions.own_far(conn, remote.crystal, wire, body, page, agent=agent, target=target, objects=objects)


# --- «Искать в чужих кристаллах» ---

def search(conn: psycopg.Connection, q, *, agent: str, crystals=None) -> dict:
    """The query, without its <private> parts, to every crystal in brief at once (at most FAR_SEARCH_AT_ONCE
    together, each waits FAR_SEARCH_WAIT seconds), with quiet=1. A record that is here already is not repeated.
    crystals — the ids the hint named («Запрос увидят: …»): only those that are still in brief are asked."""
    from concurrent.futures import ThreadPoolExecutor

    from . import person_keys, sync
    from .sync_ids import Ids
    if not isinstance(q, str) or not q.strip():
        raise FarError("q: the text of the query is required")
    if len(q) > 2000:
        raise FarError("q: at most 2000 characters", code="too_long")
    query = private.strip(q).strip()
    if not query:
        raise FarError("q: the text of the query is required")
    named = None
    if crystals is not None:
        if not isinstance(crystals, list) or len(crystals) > 200:
            raise FarError("crystals: a list of at most 200 crystal ids")
        named = {str(_uuid(c, "crystals")) for c in crystals}
    remotes = [sync.get(conn, n) for (n, cid) in conn.execute(
        f"SELECT r.name, r.crystal FROM remote r JOIN crystal cr ON cr.id = r.crystal WHERE {BRIEF} "
        "ORDER BY r.name").fetchall() if named is None or str(cid) in named]
    ways, headers = [(r, _way(conn, r, limits.FAR_SEARCH_WAIT)) for r in remotes], {}
    for r, transport in ways:                   # no request when no closing waits there; the key goes with a page
        person_keys.retry_closing(conn, r, transport)
        try:
            headers[r.id] = sync.program_header(conn, r, transport, agent)
        except sync.SyncError:                  # the name of the member is not known yet, and the server is silent
            continue

    def one(way):
        remote, transport = way
        if remote.id not in headers:
            return remote, "no_connection", None, None
        try:
            answer = transport.request("GET", "/api/v1/search", headers=headers[remote.id],
                                       params={"q": query, "quiet": "1", "limit": limits.FAR_FOUND})
            if answer.status in (401, 403):
                return remote, "closed", None, None
            if answer.status >= 300 or len(answer.body or b"") > limits.FAR_ANSWER_MAX:
                return remote, "no_connection", None, None
            found = answer.json()
        except Exception as e:                   # noqa: BLE001 — any failure of the way or the answer is «Нет связи»
            return remote, "no_connection", None, e
        if not isinstance(found, dict) or not isinstance(found.get("items", []), list):
            # one broken server (a parked domain, a captive network) never fails the search in the others (far-7)
            return remote, "no_connection", None, None
        return remote, "fresh", found, None

    with ThreadPoolExecutor(max_workers=max(1, min(limits.FAR_SEARCH_AT_ONCE, len(ways)))) as pool:
        answers = list(pool.map(one, ways))
    groups = []
    for remote, state, found, _ in answers:
        items = []
        if found is not None:
            ids = Ids(conn, remote.id, remote.crystal)
            for hit in (ids.inward(found).get("items") or [])[:limits.FAR_FOUND]:
                ref = hit.get("ref") if isinstance(hit, dict) else None
                if not isinstance(ref, str) or not ref.startswith("atm:"):
                    continue
                wire = ref.split(":", 1)[1]
                here = _here(conn, remote.crystal, wire)
                if here is not None and conn.execute("SELECT 1 FROM atom WHERE id = %s", (here,)).fetchone():
                    # the record is here already (an own version or a full crystal): shown by the own search
                    continue
                items.append({"wire": wire, "label": hit.get("label"), "snippet": hit.get("snippet"),
                              "kind": hit.get("kind")})
        groups.append({"crystal": _crystal(conn, remote), "state": state, "items": items})
    return {"q": query, "groups": groups}


def names(conn: psycopg.Connection) -> list[dict]:
    """The crystals in brief a search would ask («Запрос увидят: …»), and the kept topics of each (for «тема»)."""
    out = []
    for cid, name, about in conn.execute(
            f"SELECT r.crystal, cr.name, r.about FROM remote r JOIN crystal cr ON cr.id = r.crystal WHERE {BRIEF} "
            "ORDER BY cr.name").fetchall():
        topics = [t.get("name") for t in ((about or {}).get("topics") or []) if isinstance(t, dict)]
        out.append({"id": str(cid), "name": name, "topics": [t for t in topics if isinstance(t, str)]})
    return out
