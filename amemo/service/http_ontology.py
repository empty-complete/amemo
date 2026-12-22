"""Owner-confirmed ontology changes; exported templates contain only schema definitions."""

import io
import logging
import subprocess
import zipfile

from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import api
from ..ontology import changes, exchange, history, registry
from ..ontology.lock import encode
from . import session
from .app import API
from .http_chat import _owner
from .http_v1 import _body, _call

ROOT = f"{API}/crystals/{{id}}/ontology"


async def ontology(request):
    if request.app.state.team:
        owner = request.state.agent
    else:
        session.person_only(request, "managing the ontology")
        owner = _owner(request)
    action = request.url.path.rsplit("/", 1)[1]
    crystal = request.path_params["id"]
    body = await _body(request) if request.method == "POST" else None

    def operation(conn):
        home = changes._authorize(conn, crystal, edit=request.method == "POST")
        if request.app.state.team:
            from .. import sync_docs

            if home != sync_docs.team_crystal(conn):
                raise api.Forbidden("only the team crystal is available")
        try:
            if action == "preview":
                if isinstance(body, dict) and "upload" in body:
                    if {"lock", "artifact"} & body.keys():
                        raise ValueError("select one source")
                    lock, raw = api.ontology_upload(
                        request.app.state.settings.state, body["upload"], session.owner(request)
                    )
                    body.pop("upload")
                    body.update(lock=lock, artifact=raw)
                return changes.preview(conn, home, body, owner=owner)
            if action == "apply":
                if set(body) != {"preview"}:
                    raise ValueError("a confirmed preview ID is required")
                result = changes.apply(conn, home, body["preview"], owner=owner)
            elif action == "export":
                pkg = exchange.package(conn, home, history=False)
                output = io.BytesIO()
                with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
                    pin = pkg["lock"]
                    archive.writestr("crystal.lock", encode(pin))
                    archive.writestr(
                        pin["ontology"]["source"].get("path", "ontology.json"), pkg["artifacts"][pkg["digest"]]
                    )
                return output.getvalue()
            else:
                result = registry.state(conn, home)
                result["history"] = [
                    {"digest": d, "generation": g, "version": v}
                    for d, g, v in conn.execute(
                        "SELECT snapshot,generation,lock->'ontology'->>'version' FROM ontology_history "
                        "WHERE crystal=%s ORDER BY generation DESC",
                        (home,),
                    )
                ]
            try:
                history.materialize(conn, request.app.state.settings.state, home)
            except (OSError, subprocess.SubprocessError):
                logging.getLogger(__name__).exception("could not materialize ontology")
                result["materialized"] = False
            else:
                result["materialized"] = True
            return result
        except (ValueError, KeyError, TypeError) as exc:
            raise api.BadRequest("invalid ontology request: " + str(exc)) from exc
        except OSError as exc:
            # never a server path in the answer
            raise api.BadRequest("invalid ontology request: a file could not be read") from exc

    result = await _call(request, operation)
    headers = {"Cache-Control": "no-store"}
    if isinstance(result, bytes):
        return Response(
            result,
            media_type="application/zip",
            headers={**headers, "Content-Disposition": 'attachment; filename="ontology.zip"'},
        )
    return JSONResponse(result, headers=headers)


ROUTES = [
    Route(ROOT, ontology, methods=["GET"]),
    Route(ROOT + "/preview", ontology, methods=["POST"]),
    Route(ROOT + "/apply", ontology, methods=["POST"]),
    Route(ROOT + "/export", ontology, methods=["GET"]),
]
