"""HTTP v1 paths for reversible splits and named molecules (amemo/derived.py, migration 0017; spec
2026-12-04-amemo-personal-memory-design, «Расщепление» and «Молекула»). A thin layer like http_v1: parse, call the
storage function in the thread pool, translate derived.DerivedError into problem+json with its stable code.

Writes. Only the signed-in owner of this vault confirms a split or a group: request.state.agent must be the person
of the service (settings.agent), the login must be writable and it must not be a one-run maintenance credential.
The agent comes from the session (cookie or token) only — no header or body field names it, so a model that calls
itself person:… gets 403. Splits pin the parent revision shown in the preview; molecule changes pin the version.
Retries: split and molecule creation take a stable client_key (the storage replays the first result for the same
body); add, remove, update, dissolve and restore take an optional client_key too — when the stored version moved
past the one sent and the event at version + 1 is this very change by the owner, the current group is returned with
replayed: true instead of 409 version_conflict.

Reads. A record whose scope.visibility is private is readable only by the owner. The parent (or the molecule
member) asked for is 404 to anyone else; every other record in a response — children, parent of a child, molecule
members, link ends — is checked as well and shown only as {ref, hidden: true}, with its quotes and history details
removed. Molecule responses list the real active links among members (the reasoning), never invented edges.

Automatic (machine) splits and groups are not published here: storage refuses any agent but a person, and the
independent finished-run gating of the linking policy is a separate follow-on.
"""
from __future__ import annotations

import uuid

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import derived, link_review, lookup, verbatim
from . import problems
from .app import API, connection
from .http_v1 import _body, _call

VERSIONED_ACTIONS = ("add", "remove", "update", "dissolve", "restore")


# --- who may read and write ---------------------------------------------------------------------------------

def _owner(request: Request) -> str | None:
    """The person of this vault when the request is signed in as them, else None."""
    state = request.state
    if getattr(state, "run_principal", None) is not None:
        return None
    me = request.app.state.settings.agent
    return me if getattr(state, "agent", None) == me else None


def _writer(request: Request) -> str:
    """The owner with a writable login, or 403. The agent is never read from the request body or headers."""
    me = _owner(request)
    if me is None:
        raise problems.Problem(403, "forbidden", f"only the owner of this crystal ({request.app.state.settings.agent}) "
                                                 f"splits records and edits groups, not {request.state.agent}")
    if not request.state.can_write:
        raise problems.Problem(403, "read_only", f"the login {me} is read-only")
    return me


def _problem(e: derived.DerivedError) -> problems.Problem:
    return problems.Problem(e.status, e.code, str(e), **e.detail)


def _run(request: Request, operation):
    """Sync handler body: connection from the pool (language from Accept-Language), DerivedError → problem."""
    try:
        with connection(request) as conn:
            return operation(conn)
    except derived.DerivedError as e:
        raise _problem(e) from None


async def _arun(request: Request, operation):
    try:
        return await _call(request, operation)
    except derived.DerivedError as e:
        raise _problem(e) from None


# --- visibility ---------------------------------------------------------------------------------------------

def _describe(conn, refs, owner: bool) -> dict[str, dict]:
    """{ref: {ref, label, status, kind, revision} | {ref, hidden: true}} for atom refs, private ones hidden from all
    but the owner. Missing atoms are reported hidden as well (nothing to show)."""
    ids = {}
    for ref in dict.fromkeys(refs):
        try:
            ids[ref] = uuid.UUID(ref[4:]) if isinstance(ref, str) and ref.startswith("atm:") else None
        except ValueError:
            ids[ref] = None
    rows = {r[0]: r[1:] for r in conn.execute(
        "SELECT a.id, a.status, c.n, coalesce(c.payload->'scope'->>'visibility', '') FROM atom a "
        "JOIN atom_current c ON c.atom_id = a.id WHERE a.id = ANY(%s::uuid[])",
        ([i for i in ids.values() if i],)).fetchall()}
    names = lookup.labels(conn, [r for r, i in ids.items() if i in rows])
    out = {}
    for ref, atom_id in ids.items():
        row = rows.get(atom_id)
        if row is None or (row[2] == "private" and not owner):
            out[ref] = {"ref": ref, "hidden": True}
            continue
        info = names.get(ref) or {}
        out[ref] = {"ref": ref, "label": info.get("label") or ref, "status": row[0], "revision": row[1],
                    **({"kind": info["kind"]} if info.get("kind") else {})}
    return out


def _visible_root(conn, ref: str, owner: bool) -> dict:
    """The record a read is about: 404 when it is missing or private to someone else (no hint that it exists)."""
    if not isinstance(ref, str) or not ref.startswith("atm:"):
        raise problems.Problem(400, "not_atom", f"{ref!r} is not an atom reference (atm:<uuid>)")
    seen = _describe(conn, [ref], owner)[ref]
    if seen.get("hidden"):
        raise problems.Problem(404, "not_found", f"{ref}: no such record")
    return seen


def _redact_op(op: dict, labels: dict) -> dict:
    out = dict(op)
    out["children"] = [c if not labels.get(c["ref"], {}).get("hidden")
                       else {"ref": c["ref"], "position": c["position"], "hidden": True} for c in op["children"]]
    return out


def _parent_text(conn, ref: str) -> dict:
    """The text that split spans index (link_review.revision_text of the current revision) and its revision."""
    row = conn.execute("SELECT c.n, c.payload, c.id FROM atom_current c WHERE c.atom_id = %s",
                       (uuid.UUID(ref[4:]),)).fetchone()
    # the exact text (amemo.verbatim): what the record shows, and what derived._parent_revision checks spans against
    return {"revision": row[0], "text": link_review.revision_text(verbatim.overlay(conn, "atom", row[2], row[1]))}


# --- molecule view ------------------------------------------------------------------------------------------

def _molecule_view(conn, view: dict, owner: bool) -> dict:
    """A molecule with labelled members, the real links among them (rel, ends) and split provenance; a hidden
    member stays a bare ref and the history entries that name it lose their details."""
    members = view["members"]
    every = set(members)
    for event in view.get("history", []):
        every.update(event["detail"].get("members", []))
        if isinstance(event["detail"].get("atom"), str):
            every.add(event["detail"]["atom"])
    labels = _describe(conn, sorted(every), owner)
    hidden = {r for r, d in labels.items() if d.get("hidden")}
    ids = [uuid.UUID(r[4:]) for r in members]
    links = [{"link_id": str(i), "rel": rel, "src": f"atm:{s}", "dst": f"atm:{d}"} for i, rel, s, d in conn.execute(
        "SELECT l.id, l.rel, l.src_atom, l.dst_atom FROM link l WHERE l.retired_at IS NULL AND l.rel = ANY(%(rels)s) "
        "AND l.src_atom = ANY(%(ids)s::uuid[]) AND l.dst_atom = ANY(%(ids)s::uuid[]) "
        f"AND {link_review.shown_sql()} ORDER BY l.id",
        {"rels": list(derived.CONNECTING), "ids": ids})]
    provenance = [{"rel": "derived_from", "src": f"atm:{c}", "dst": f"atm:{p}"} for c, p in conn.execute(
        "SELECT c.atom_id, d.atom_id FROM atom_current c JOIN atom_derived d ON d.revision_id = c.id "
        "WHERE c.atom_id = ANY(%(ids)s::uuid[]) AND d.atom_id = ANY(%(ids)s::uuid[]) ORDER BY 1, 2", {"ids": ids})]
    history = []
    for event in view.get("history", []):
        named = set(event["detail"].get("members", [])) | {event["detail"].get("atom")}
        history.append({**event, "detail": {}} if named & hidden else event)
    out = {k: v for k, v in view.items() if k not in ("history",)}
    out.update(members=[labels[r] for r in members], history=history,
               links=[x for x in links if x["src"] not in hidden and x["dst"] not in hidden],
               provenance=[x for x in provenance if x["src"] not in hidden and x["dst"] not in hidden])
    return out


def _replay(conn, molecule_id, version, action: str, detail: dict, agent: str, owner: bool) -> dict | None:
    """A retry of a versioned change that already went through: the event at version + 1 is the same change by the
    same owner. Returns the current view with replayed: true, or None."""
    if not isinstance(version, int) or isinstance(version, bool):
        return None
    row = conn.execute("SELECT action, detail, agent FROM molecule_event WHERE molecule_id = %s AND version = %s",
                       (molecule_id, version + 1)).fetchone()
    if row is None or row[0] != action or row[2] != agent:
        return None
    if any(row[1].get(k) != v for k, v in detail.items()):
        return None
    return {**_molecule_view(conn, derived.molecule(conn, molecule_id), owner), "replayed": True}


def _versioned(request: Request, mid, body: dict, action: str, operation, detail: dict):
    """Run a versioned molecule change; a stale version that is in fact this same change already applied (a retry
    after a lost response) replays instead of 409. The retry is recognised by client_key presence plus an equal
    event — the key itself is not stored by the storage layer (see the module docstring)."""
    agent = _writer(request)
    owner = True

    def run(conn):
        try:
            done = operation(conn, agent)
        except derived.Conflict as e:
            if e.code == "version_conflict" and body.get("client_key"):
                replayed = _replay(conn, derived._uuid(mid, "molecule_id"), body.get("version"), action, detail,
                                   agent, owner)
                if replayed is not None:
                    return replayed
            raise
        return {**_molecule_view(conn, done, owner), "changeset_id": done.get("changeset_id"), "replayed": False}
    return run


# --- handlers -----------------------------------------------------------------------------------------------

def get_record_derived(request: Request) -> JSONResponse:
    """Card read: splits of this atom (as parent and as child), the groups it is in, labels of every record named,
    the split-able text of the current revision, and whether this login may change them."""
    ref = request.path_params["ref"]
    owner = _owner(request) is not None

    def run(conn):
        _visible_root(conn, ref, owner)
        splits = derived.splits(conn, ref)
        groups = derived.molecules_of(conn, ref)
        refs = [ref]
        for op in splits["as_parent"]:
            refs += [c["ref"] for c in op["children"]]
        if splits["as_child"]:
            refs.append(splits["as_child"]["parent"])
        for g in groups:
            refs += g["members"]
        labels = _describe(conn, refs, owner)
        as_child = splits["as_child"]
        if as_child and labels[as_child["parent"]].get("hidden"):
            as_child = {"parent": as_child["parent"], "hidden": True, "state": as_child["state"]}
        return {"ref": ref, **_parent_text(conn, ref),
                "can_edit": owner and bool(request.state.can_write),
                "as_parent": [_redact_op(op, labels) for op in splits["as_parent"]], "as_child": as_child,
                "molecules": [{**g, "members": [labels[m] for m in g["members"]]} for g in groups],
                "labels": labels}
    return JSONResponse(_run(request, run))


async def preview_split(request: Request) -> JSONResponse:
    ref = request.path_params["ref"]
    body = await _body(request)
    _writer(request)

    def run(conn):
        _visible_root(conn, ref, True)
        return derived.split_preview(conn, ref, body.get("parts"), revision=body.get("revision"))
    return JSONResponse(await _arun(request, run))


async def apply_split(request: Request) -> JSONResponse:
    ref = request.path_params["ref"]
    body = await _body(request)
    agent = _writer(request)

    def run(conn):
        _visible_root(conn, ref, True)
        done = derived.split_apply(conn, ref, body.get("parts"), agent=agent, revision=body.get("revision"),
                                   client_key=body.get("client_key"), reason=body.get("reason"))
        labels = _describe(conn, [c["ref"] for c in done["children"]], True)
        return {**done, "labels": labels}
    done = await _arun(request, run)
    return JSONResponse(done, status_code=200 if done["replayed"] else 201)


async def undo_split(request: Request) -> JSONResponse:
    op_id = request.path_params["id"]
    body = await _body(request)
    agent = _writer(request)
    report = await _arun(request, lambda conn: derived.split_undo(conn, op_id, agent=agent, reason=body.get("reason")))
    return JSONResponse(report)


def get_molecule(request: Request) -> JSONResponse:
    owner = _owner(request) is not None

    def run(conn):
        view = _molecule_view(conn, derived.molecule(conn, request.path_params["id"]), owner)
        if view["members"] and all(m.get("hidden") for m in view["members"]):
            raise problems.Problem(404, "not_found", "no such group")
        return {**view, "can_edit": owner and bool(request.state.can_write)}
    return JSONResponse(_run(request, run))


async def create_molecule(request: Request) -> JSONResponse:
    body = await _body(request)
    agent = _writer(request)

    def run(conn):
        done = derived.molecule_create(conn, agent=agent, name=body.get("name"), rationale=body.get("rationale"),
                                       members=body.get("members"), client_key=body.get("client_key"))
        return {**_molecule_view(conn, done, True), "changeset_id": done.get("changeset_id"),
                "replayed": done["replayed"]}
    done = await _arun(request, run)
    return JSONResponse(done, status_code=200 if done["replayed"] else 201)


async def update_molecule(request: Request) -> JSONResponse:
    mid = request.path_params["id"]
    body = await _body(request)
    detail = {k: {"after": body[k]} for k in ("name", "rationale") if isinstance(body.get(k), str)}
    run = _versioned(request, mid, body, "update", lambda conn, agent: derived.molecule_update(
        conn, mid, agent=agent, version=body.get("version"), name=body.get("name"), rationale=body.get("rationale")),
        {})
    if detail:
        # an update replays only when every new value equals the stored «after»
        def run_checked(conn, _run=run):
            out = _run(conn)
            if out.get("replayed"):
                last = next(h for h in reversed(out["history"]) if h["version"] == body["version"] + 1)
                if any(last["detail"].get(k, {}).get("after") != v["after"] for k, v in detail.items()):
                    raise problems.Problem(409, "version_conflict", "the group changed since this version")
            return out
        return JSONResponse(await _arun(request, run_checked))
    return JSONResponse(await _arun(request, run))


def _reason(body: dict):
    reason = body.get("reason")
    return reason.strip() if isinstance(reason, str) else reason


def _member_change(action: str):
    async def handler(request: Request) -> JSONResponse:
        mid = request.path_params["id"]
        body = await _body(request)
        operation = derived.molecule_add if action == "add" else derived.molecule_remove
        run = _versioned(request, mid, body, action, lambda conn, agent: operation(
            conn, mid, body.get("ref"), agent=agent, version=body.get("version"), reason=body.get("reason")),
            {"atom": body.get("ref"), "reason": _reason(body)})
        return JSONResponse(await _arun(request, run))
    handler.__name__ = f"{action}_member"
    return handler


def _state_change(action: str):
    async def handler(request: Request) -> JSONResponse:
        mid = request.path_params["id"]
        body = await _body(request)
        operation = derived.molecule_dissolve if action == "dissolve" else derived.molecule_restore
        run = _versioned(request, mid, body, action, lambda conn, agent: operation(
            conn, mid, agent=agent, version=body.get("version"), reason=body.get("reason")),
            {"reason": _reason(body)})
        return JSONResponse(await _arun(request, run))
    handler.__name__ = f"{action}_molecule"
    return handler


ROUTES = [
    Route(f"{API}/records/{{ref}}/derived", get_record_derived, methods=["GET"]),
    Route(f"{API}/records/{{ref}}/split/preview", preview_split, methods=["POST"]),
    Route(f"{API}/records/{{ref}}/split", apply_split, methods=["POST"]),
    Route(f"{API}/splits/{{id}}/undo", undo_split, methods=["POST"]),
    Route(f"{API}/molecules", create_molecule, methods=["POST"]),
    Route(f"{API}/molecules/{{id}}", get_molecule, methods=["GET"]),
    Route(f"{API}/molecules/{{id}}", update_molecule, methods=["PATCH"]),
    Route(f"{API}/molecules/{{id}}/members/add", _member_change("add"), methods=["POST"]),
    Route(f"{API}/molecules/{{id}}/members/remove", _member_change("remove"), methods=["POST"]),
    Route(f"{API}/molecules/{{id}}/dissolve", _state_change("dissolve"), methods=["POST"]),
    Route(f"{API}/molecules/{{id}}/restore", _state_change("restore"), methods=["POST"]),
]
