"""Owner-only controls for the personal Catalyst memory. Agent identities and selections are never read from JSON."""
from contextlib import nullcontext

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api, authorship, lang, private, visibility
from ..agents import memory
from ..catalyst import memory_policy as policy
from . import session
from .app import API
from .http_v1 import _body, _call


def _operation(conn, owner):
    # 01A installs the service's single policy evaluator. Until then, there is no agent scope.
    try:
        from ..catalyst.scope import operation
    except ModuleNotFoundError as e:
        if e.name != "amemo.catalyst.scope":
            raise
        return nullcontext()
    return operation(conn, owner, granted=visibility.current())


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
        "JOIN atom_revision r ON r.id=d.source_revision WHERE r.atom_id=a.id AND i.owner=%s) "
        "ORDER BY c.recorded_at DESC,a.id LIMIT 50", (list(policy.ACTIVE), atom, atom, authorship.KEEPER_AGENT, owner))
    return [(aid, head, n, payload) for aid, head, n, payload in rows if not private.marked_fields(payload)]


def _state(conn, owner):
    items = []
    with _operation(conn, owner):
        for partition in ("linker", "reviewer"):
            heads, _ = policy.eligible(conn, owner, partition)
            for atom, head, n, payload, purpose in conn.execute(
                    "SELECT i.atom,c.id,c.n,c.payload,i.purpose FROM catalyst_memory_item i JOIN atom_current c "
                    "ON c.atom_id=i.atom WHERE c.id=ANY(%s::uuid[]) ORDER BY c.recorded_at DESC,i.atom",
                    (list(heads.values()),)):
                sources = [{"ref": f"atm:{aid}", "revision": number} for aid, number in conn.execute(
                    "SELECT r.atom_id,r.n FROM catalyst_dependency d JOIN atom_revision r ON r.id=d.source_revision "
                    "WHERE d.result_id=%s ORDER BY r.atom_id", (atom,))]
                items.append({**memory._item(f"atm:{atom}", n, payload), "note": lang.pick(payload.get("body")) or "",
                              "partition": partition, "purpose": purpose,
                              "sources": sources})
        legacy = [memory._item(f"atm:{atom}", n, payload) for atom, _, n, payload in _legacy(conn, owner)]
    return {**policy.consent(conn, owner), "items": items, "legacy": legacy}


async def settings(request):
    session.person_only(request, "manage Catalyst memory")
    owner = request.app.state.settings.agent
    if request.method == "GET":
        if request.url.path.endswith("/consent"):
            return JSONResponse(await _call(request, lambda c: policy.consent(c, owner)))
        return JSONResponse(await _call(request, lambda c: _state(c, owner)))
    body = await _body(request)
    if request.method == "POST":
        if set(body) != {"text"}:
            raise api.BadRequest("send the owner's statement as text")
        def remember(conn):
            with _operation(conn, owner):
                return memory.write(conn, request.app.state.store, request.app.state.settings.docs, body["text"],
                                    owner=owner, purpose="agreement", sources=(), owner_statement=True)
        return JSONResponse(await _call(request, remember))
    if set(body) != {"profile", "epoch"}:
        raise api.BadRequest("profile and its current epoch are required")
    return JSONResponse(await _call(request, lambda c: policy.set_consent(c, owner, body["profile"], body["epoch"])))


async def change(request):
    session.person_only(request, "manage Catalyst memory")
    state = request.app.state
    owner = state.settings.agent
    atom = request.path_params["atom"]
    body = await _body(request)
    action = body.get("action")
    if action not in ("include", "correct", "delete", "forget") or type(body.get("revision")) is not int:
        raise api.BadRequest("choose a memory action and its displayed revision")
    if set(body) != ({"action", "revision", "text"} if action == "correct" else {"action", "revision"}):
        raise api.BadRequest("unexpected memory action fields")

    def apply(conn):
        with conn.transaction():
            policy.lock(conn, owner)
            with _operation(conn, owner):
                if action == "include":
                    old = _legacy(conn, owner, atom)
                    if not old or old[0][2] != body["revision"]:
                        raise api.Missing("note unavailable")
                    _, head, _, payload = old[0]
                    text = lang.pick(payload.get("body")) or lang.pick(payload.get("summary_plain"))
                    memory.write(conn, state.store, state.settings.docs, text, title=lang.pick(payload.get("label")),
                                 owner=owner, purpose="agreement", sources=[head])
                    return {"updated": True}
                row = conn.execute("SELECT i.partition,c.n,c.payload FROM catalyst_memory_item i "
                                   "JOIN atom_current c ON c.atom_id=i.atom WHERE i.owner=%s AND i.atom=%s",
                                   (owner, atom)).fetchone()
                if not row or atom not in policy.eligible(conn, owner, row[0])[0]:
                    raise api.Missing("note unavailable")
            if row[1] != body["revision"]:
                raise api.Conflict("refresh this note", code="stale_revision")
            if action == "correct":
                text = body["text"]
                if not isinstance(text, str) or not text.strip() or len(text) > memory.NOTE_MAX or private.marked(text):
                    raise api.BadRequest("expected a short correction without private spans")
                code = lang.current() or "en"
                label = text.strip().splitlines()[0][:memory.LABEL_MAX]
                payload = {**row[2], "body": {code: text.strip()}, "label": {code: label}, "summary_plain": {code: label}}
                api.submit(conn, state.store, state.settings.docs, agent=owner, proposals=[
                    {"target": "atom", "record_id": str(atom), "base_revision": row[1], "payload": payload}])
            seeds = [atom]
            if action == "forget":
                for text in (row[2].get("body") or {}).values():
                    conn.execute("INSERT INTO catalyst_suppressed(owner,fingerprint) VALUES (%s,%s) ON CONFLICT DO NOTHING",
                                 (owner, policy.fingerprint(text)))
                seeds += [r[0] for r in conn.execute("WITH RECURSIVE basis(atom) AS (SELECT %s::uuid UNION "
                             "SELECT r.atom_id FROM basis b JOIN catalyst_dependency d ON d.result_id=b.atom "
                             "JOIN atom_revision r ON r.id=d.source_revision) "
                             "INSERT INTO catalyst_exclusion(owner,source_atom) SELECT %s,atom FROM basis "
                             "ON CONFLICT DO NOTHING RETURNING source_atom", (atom, owner))]
            policy.invalidate(conn, owner, seeds, forget=action in ("forget", "delete"))
            return {"updated": True}
    return JSONResponse(await _call(request, apply))


ROUTES = [Route(f"{API}/catalyst/consent", settings, methods=["GET"]),
          Route(f"{API}/catalyst/memory", settings, methods=["GET", "PUT", "POST"]),
          Route(f"{API}/catalyst/memory/{{atom:uuid}}", change, methods=["POST"])]
