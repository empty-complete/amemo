"""Owner-only controls for the personal Catalyst memory. Agent identities and selections are never read from JSON."""

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api, authorship, lang, private, rights, search, visibility
from ..agents import memory
from ..catalyst import destinations
from ..catalyst import memory_policy as policy
from ..catalyst.scope import operation
from . import session
from .app import API
from .http_v1 import _body, _call


def _owner(request):
    session.person_only(request, "manage Catalyst memory")
    owner = request.app.state.settings.agent
    if not api.is_owner(request.state.agent, request.state.can_write, owner):
        raise api.Forbidden("only the signed-in owner can manage Catalyst memory")
    return owner


def _legacy(conn, owner, atom=None):
    if not policy.scope(owner):
        return []
    rows = conn.execute(
        "SELECT a.id,c.id,c.n,c.payload FROM atom a JOIN atom_current c ON c.atom_id=a.id "
        "WHERE a.status=ANY(%s) AND (%s::uuid IS NULL OR a.id=%s) "
        "AND c.payload #>> '{scope,visibility}' IS DISTINCT FROM 'private' "
        "AND NOT EXISTS (SELECT FROM catalyst_memory_item i WHERE i.atom=a.id) "
        "AND NOT EXISTS (SELECT FROM remote t WHERE t.crystal=a.crystal) "
        f"AND {visibility.sql('a')} AND {authorship.origin_sql('atom', 'a.id')}=%s "
        "AND NOT EXISTS (SELECT FROM catalyst_dependency d JOIN catalyst_memory_item i ON i.atom=d.result_id "
        "JOIN atom_revision r ON r.id=d.source_revision WHERE r.atom_id=a.id AND i.owner=%s AND NOT d.beside) "
        "ORDER BY c.recorded_at DESC,a.id LIMIT 50", (list(policy.ACTIVE), atom, atom, authorship.KEEPER_AGENT, owner))
    return [(aid, head, n, payload) for aid, head, n, payload in rows if not private.marked_fields(payload)]


def _state(conn, owner):
    items = []
    with operation(conn, owner, granted=visibility.current()):
        partitions = conn.execute("SELECT DISTINCT partition FROM catalyst_memory_item WHERE owner=%s ORDER BY partition",
                                  (owner,)).fetchall()
        for (partition,) in partitions:
            heads, _ = policy.eligible(conn, owner, partition, management=True)
            for atom, head, n, payload, purpose, at in conn.execute(
                    "SELECT i.atom,c.id,c.n,c.payload,i.purpose,c.recorded_at "
                    "FROM catalyst_memory_item i JOIN atom_current c ON c.atom_id=i.atom "
                    "WHERE c.id=ANY(%s::uuid[]) ORDER BY c.recorded_at DESC,i.atom",
                    (list(heads.values()),)):
                sources = [{"ref": f"atm:{aid}", "revision": number} for aid, number in conn.execute(
                    "SELECT r.atom_id,r.n FROM catalyst_dependency d JOIN atom_revision r ON r.id=d.source_revision "
                    "WHERE d.result_id=%s ORDER BY r.atom_id", (atom,))]
                items.append({**memory._item(f"atm:{atom}", n, payload), "note": lang.pick(payload.get("body")) or "",
                              "partition": partition, "purpose": purpose, "at": at.isoformat(), "sources": sources})
        legacy = [memory._item(f"atm:{atom}", n, payload) for atom, _, n, payload in _legacy(conn, owner)]
    return {**policy.consent(conn, owner), "items": items, "legacy": legacy}


async def settings(request):
    owner = _owner(request)
    if request.method == "GET":
        if request.url.path.endswith("/consent"):
            return JSONResponse(await _call(request, lambda c: policy.consent(c, owner)))
        return JSONResponse(await _call(request, lambda c: _state(c, owner)), headers={"Cache-Control": "no-store"})
    body = await _body(request)
    if request.method == "POST":
        if set(body) != {"text"}:
            raise api.BadRequest("send the owner's statement as text")
        def remember(conn):
            with operation(conn, owner, granted=visibility.current()):
                return memory.write(conn, request.app.state.store, request.app.state.settings.docs, body["text"],
                                    owner=owner, purpose="agreement", sources=(), owner_statement=True)
        return JSONResponse(await _call(request, remember))
    if set(body) != {"profile", "epoch"}:
        raise api.BadRequest("profile and its current epoch are required")
    return JSONResponse(await _call(request, lambda c: policy.set_consent(c, owner, body["profile"], body["epoch"])))


async def change(request):
    owner = _owner(request)
    state = request.app.state
    atom = request.path_params["atom"]
    body = await _body(request)
    action = body.get("action")
    if action not in ("include", "correct", "delete", "forget") or type(body.get("revision")) is not int:
        raise api.BadRequest("choose a memory action and its displayed revision")
    if set(body) != ({"action", "revision", "text"} if action == "correct" else {"action", "revision"}):
        raise api.BadRequest("unexpected memory action fields")

    def apply(conn):
        with conn.transaction():
            policy.lock(conn, owner, invalidating=action != "include")
            with operation(conn, owner, granted=visibility.current()):
                if action == "include":
                    old = _legacy(conn, owner, atom)
                    if not old or old[0][2] != body["revision"]:
                        raise api.Missing("note unavailable")
                    _, head, _, payload = old[0]
                    text = search.whole_text(payload) or lang.pick(payload.get("summary_plain"))
                    home = destinations.assignments(conn, owner).get("catalyst")
                    with rights.pressed(conn, [home] if home else []):         # the owner puts it into his memory
                        memory.write(conn, state.store, state.settings.docs, text,
                                     title=lang.pick(payload.get("label")), owner=owner, purpose="agreement",
                                     sources=[head])
                    return {"updated": True}
                item = conn.execute("SELECT partition FROM catalyst_memory_item WHERE owner=%s AND atom=%s",
                                    (owner, atom)).fetchone()
                head = policy.eligible(conn, owner, item[0], management=True)[0].get(atom) if item else None
                if head is None:
                    raise api.Missing("note unavailable")
                row = conn.execute("SELECT n,payload FROM atom_current WHERE atom_id=%s AND id=%s",
                                   (atom, head)).fetchone()
                if not row:
                    raise api.Conflict("refresh this note", code="stale_revision")
            if row[0] != body["revision"]:
                raise api.Conflict("refresh this note", code="stale_revision")
            if action == "correct":
                text = body["text"]
                if not isinstance(text, str) or not text.strip():
                    raise api.BadRequest("expected a short correction without private spans")
                if private.marked(text) or len(text) > memory.NOTE_MAX:
                    raise api.BadRequest("expected a short correction without private spans",
                                         code="private_mark" if private.marked(text) else "too_long")
                code = lang.current() or "en"
                label = text.strip().splitlines()[0][:memory.LABEL_MAX]
                payload = {**row[1], "body": {code: text.strip()}, "label": {code: label}, "summary_plain": {code: label}}
                api.submit(conn, state.store, state.settings.docs, agent=owner, proposals=[
                    {"target": "atom", "record_id": str(atom), "base_revision": row[0], "payload": payload}])
            seeds = [atom]
            if action == "forget":
                for text in (row[1].get("body") or {}).values():
                    conn.execute("INSERT INTO catalyst_suppressed(owner,fingerprint) VALUES (%s,%s) ON CONFLICT DO NOTHING",
                                 (owner, policy.fingerprint(text)))
                # what it was drawn from is read no more; what only stood beside it stays (memory_policy.register)
                seeds += [r[0] for r in conn.execute("WITH RECURSIVE basis(atom) AS (SELECT %s::uuid UNION "
                             "SELECT r.atom_id FROM basis b JOIN catalyst_dependency d ON d.result_id=b.atom "
                             "JOIN atom_revision r ON r.id=d.source_revision WHERE NOT d.beside) "
                             "INSERT INTO catalyst_exclusion(owner,source_atom) SELECT %s,atom FROM basis "
                             "ON CONFLICT DO NOTHING RETURNING source_atom", (atom, owner))]
            policy.invalidate(conn, owner, seeds, forget=action in ("forget", "delete"))
            return {"updated": True}
    return JSONResponse(await _call(request, apply))


async def destination_settings(request):
    owner = _owner(request)
    body = await _body(request) if request.method == "PUT" else None

    def apply(conn):
        if body is None:
            return destinations.listing(conn, owner)
        if not isinstance(body, dict) or set(body) != {"purpose", "crystal"}:
            raise api.BadRequest("expected {purpose, crystal}")
        return destinations.assign(conn, owner, body["purpose"], body["crystal"])
    return JSONResponse(await _call(request, apply))


ROUTES = [Route(f"{API}/catalyst/consent", settings, methods=["GET"]),
          Route(f"{API}/catalyst/destinations", destination_settings, methods=["GET", "PUT"]),
          Route(f"{API}/catalyst/memory", settings, methods=["GET", "PUT", "POST"]),
          Route(f"{API}/catalyst/memory/{{atom:uuid}}", change, methods=["POST"])]
