"""The local owner's versioned context, dialogue and confirmation endpoints."""
from uuid import UUID

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import team, visibility
from ..agents import chat
from ..catalyst import dialogue, orchestrator, scope
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_chat import _login, _owner, changed
from .http_v1 import _body, _call


def mentions(conn, registry, args, owner=None):
    kind, term = args.get("kind"), args.get("q", "").casefold()
    cursor = args.get("offset", "0")
    if len(term) > 160 or not cursor.isdecimal() or len(cursor) > 8:
        raise Refused("invalid_query")
    offset = int(cursor)
    if kind == "role":
        from ..catalyst.team.registry import aliases as team_aliases
        from ..catalyst.team.runtime import INNER
        aliases = team_aliases(conn, owner, registry) if owner else registry.dialogue_roles
        # only roles that answer a person: the inner steps of research and of the ontology wizard are not offered
        aliases = {k: v for k, v in aliases.items() if k not in INNER}
        rows = [(k, aliases[k] if (term and term not in k) or aliases[k] != registry.dialogue_roles.get(k) else k) for k in sorted(aliases)
                if term in k or term in aliases[k].casefold()]
        rows = rows[offset:offset+26]
    elif kind == "crystal":
        rows = conn.execute("SELECT id::text,name FROM crystal WHERE id=ANY(%s::uuid[]) "
                            "AND position(%s in lower(name))>0 ORDER BY lower(name),id LIMIT 26 OFFSET %s",
                            (list(visibility.current()), term, offset)).fetchall()
    elif kind in ("tag", "atom", "object"):
        if kind == "tag":
            query = ("SELECT DISTINCT t AS id,t AS label FROM atom_current r JOIN atom a ON a.id=r.atom_id "
                     "CROSS JOIN LATERAL jsonb_array_elements_text(r.payload->'tags') t WHERE ")
        else:
            query = ("SELECT a.id::text AS id,coalesce(nullif(r.payload->'label'->>'en',''),"
                     "r.payload->'label'->>'ru',a.key) AS label FROM atom a JOIN atom_current r ON r.atom_id=a.id WHERE ")
        sql = query + visibility.sql("a")
        params = []
        crystal, tag = args.get("crystal"), args.get("tag")
        if crystal:
            sql += " AND a.crystal=%s"
            params.append(orchestrator.atom_ids([crystal])[0])
        if tag:
            sql += " AND coalesce(r.payload->'tags','[]'::jsonb) ? %s"
            params.append(tag)
        if kind == "object":
            sql += " AND a.kind=%s"
            params.append(args.get("object_kind", "person"))
        rows = conn.execute("SELECT id,label FROM (" + sql + ") m WHERE position(%s in lower(label))>0 "
                            "ORDER BY lower(label),id LIMIT 26 OFFSET %s", (*params, term, offset)).fetchall()
    else:
        raise Refused("invalid_mention")
    return {"items": [{"id": id_, "label": label} for id_, label in rows[:25]],
            "next": offset + 25 if len(rows) > 25 else None}


async def endpoint(request):
    session.person_only(request, "Catalyst dialogue")
    principal, login = _owner(request), _login(request)
    state = request.app.state
    body = await _body(request) if request.method == "POST" else {}
    path, params = request.url.path, request.path_params

    def operate(conn):
        if team.initialised(conn):
            raise Refused("scope_unavailable", 403)
        args = (conn, state.catalyst_registry, state.catalyst_owner, login)
        if path.endswith("/preview"):
            if set(body) != {"command", "crystal", "request"} or not isinstance(body["request"], dict):
                raise Refused("invalid_preview")
            crystal = UUID(orchestrator.atom_ids([body["crystal"]])[0])
            handler = state.catalyst_registry.previews.get(body["command"]) if isinstance(body["command"], str) else None
            if handler is None:
                raise Refused("preview_unavailable", 409)
            with conn.transaction(), scope.operation(conn, principal, selection=scope.Selection(crystals=frozenset({crystal}))):
                if visibility.current() != {crystal} or visibility.current_atoms() is not None:
                    raise Refused("scope_unavailable", 403)
                try:
                    return {"preview": handler(conn, crystal, body["request"], owner=principal)}
                except (ValueError, KeyError, TypeError, OSError) as exc:
                    raise Refused("invalid_preview") from exc
        if path.endswith("/mentions"):
            with scope.operation(conn, principal):
                return mentions(conn, state.catalyst_registry, request.query_params, state.catalyst_owner)
        if path.endswith("/context"):
            if set(body) - {"map"} != {"atoms", "language"} or body.get("map", False) not in (True, False):
                raise Refused("invalid_context")
            ids = orchestrator.atom_ids(body.get("atoms"))
            # The map reads the requested records in every crystal the policy allows (a derived note's basis or a
            # mentioned record need not be in the set); the chat keeps the ceiling of exactly these records.
            selection = scope.Selection() if body.get("map") else scope.Selection(atoms=frozenset(map(UUID, ids)))
            with conn.transaction(), scope.operation(conn, principal, selection=selection):
                return orchestrator.preview(conn, ids, body.get("language"), partial=body.get("map", False))
        if path.endswith("/badge"):
            return dialogue.badge(*args)
        if "thread" in params:
            return dialogue.history(*args, str(params["thread"]), seen=request.method == "POST")
        if "job" in params:
            if path.endswith("/confirm"):
                return dialogue.confirm(*args, params["job"], body, state.store, state.settings.docs)
            if path.endswith("/again"):
                return dialogue.again(*args, params["job"], body)
            return dialogue.propose(*args, params["job"], body)
        return dialogue.start(*args, body)

    try:
        value = await _call(request, operate)
    except (Refused, chat.ChatError) as exc:
        extra = exc.extra if isinstance(exc, chat.ChatError) else {}
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " "), **extra) from None
    if path.endswith(("/dialogue", "/again")):              # a job started: the other windows show it at once
        changed(request, value["thread"])
    return JSONResponse(value, headers={"Cache-Control": "no-store"})


ROUTES = [Route(API + "/catalyst/dialogue", endpoint, methods=["POST"]),
          Route(API + "/catalyst/dialogue/preview", endpoint, methods=["POST"]),
          Route(API + "/catalyst/dialogue/context", endpoint, methods=["POST"]),
          Route(API + "/catalyst/dialogue/mentions", endpoint),
          Route(API + "/catalyst/dialogue/badge", endpoint),
          Route(API + "/catalyst/dialogue/threads/{thread:uuid}", endpoint, methods=["GET", "POST"]),
          Route(API + "/catalyst/dialogue/{job:uuid}/again", endpoint, methods=["POST"]),
          Route(API + "/catalyst/dialogue/{job:uuid}/proposal", endpoint, methods=["POST"]),
          Route(API + "/catalyst/dialogue/{job:uuid}/confirm", endpoint, methods=["POST"])]
