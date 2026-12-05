"""Read-only atom navigation for MCP Apps. A receipt proves which revisions a completed read returned."""
from collections import OrderedDict
from importlib import resources
from threading import Lock
from uuid import UUID, uuid4

from .. import api, lang, lookup, private, recipes, search, verbatim

URI = "ui://amemo/atom-explorer-v1.html"
MIME = "text/html;profile=mcp-app"
ACTIVE = ("draft", "needs_review", "auto_verified", "verified")
MAX_READS = 20


class ReadReceipts:
    """Keep references only, scoped to the caller. Insertion order records completed batches (including revisits)."""

    def __init__(self):
        self._reads = OrderedDict()
        self._lock = Lock()

    def issue(self, caller, visits):
        if not visits:
            return {}
        key = str(uuid4())
        with self._lock:
            self._reads[key] = (caller.session, tuple(visits))
            if len(self._reads) > 4096:
                self._reads.popitem(last=False)
        return {"read_id": key}

    def resolve(self, caller, keys):
        requested = set(keys)
        with self._lock:
            reads = [visits for key, (session, visits) in self._reads.items()
                     if key in requested and session == caller.session]
        if len(reads) != len(requested):
            raise api.Missing("a read receipt is unavailable in this session; reopen the notes to start a new trail")
        return [visit for batch in reads for visit in batch]


def html():
    return (resources.files("amemo.service") / "atom_explorer.html").read_text(encoding="utf-8")


def _marked(value):
    if isinstance(value, dict):
        return any(private.marked(k) or _marked(v) for k, v in value.items())
    if isinstance(value, list):
        return any(_marked(item) for item in value)
    return private.marked(value)


def _visible(conn, visits):
    """Check both the pinned revision and current visibility before sharing any field, including titles."""
    if not visits:
        return {}
    ids, revisions = zip(*[(ref[4:], revision) for ref, revision in dict.fromkeys(visits)])
    rows = conn.execute(
        "SELECT a.id, wanted.n, r.n, r.id, r.payload, cur.payload, a.status FROM "
        "unnest(%s::uuid[], %s::int[]) AS wanted(id,n) JOIN atom a ON a.id=wanted.id "
        "JOIN atom_current cur ON cur.atom_id=a.id JOIN atom_revision r ON r.atom_id=a.id "
        "AND r.n=coalesce(wanted.n,cur.n) WHERE a.status=ANY(%s) AND r.review_state <> 'declined' "
        "AND coalesce(cur.payload->'scope'->>'visibility','') <> 'private' "
        "AND coalesce(r.payload->'scope'->>'visibility','') <> 'private'", (list(ids), list(revisions), list(ACTIVE)))
    return {(f"atm:{aid}", wanted): (n, rid, payload, status) for aid, wanted, n, rid, payload, current, status in rows
            if not _marked(payload) and not _marked(current)}


def _label(ref, row):
    revision, _, payload, status = row
    return {"ref": ref, "revision": revision, "label": lang.pick(payload.get("label"), lang.current()) or ref,
            "status": status}


def _note(conn, ref, row):
    _, rid, payload, _ = row
    payload = verbatim.overlay(conn, "atom", rid, payload)
    body = (lang.pick(payload.get("body"), lang.current()) or lang.pick(payload.get("summary_plain"), lang.current())
            or search.shown_text(payload, "atom", lang.current()))
    return {**_label(ref, row), "body": body, "kind": payload.get("kind")}


def _around(conn, ref, row):
    edges = []
    for link in lookup.links(conn, ref[4:]):
        outgoing = link["src"] == ref
        other = link["dst"] if outgoing else link["src"]
        if other.startswith("atm:"):
            edges.append((other, link["rel"], "out" if outgoing else "in"))
    visible = _visible(conn, [(other, None) for other, _, _ in edges])
    note = _note(conn, ref, row)
    codes = {relation for _, relation, _ in edges} | {note["kind"], note["status"]}
    terms = {(scheme, code): labels for scheme, code, labels in conn.execute(
        "SELECT scheme, code, data->'label' FROM concept WHERE code=ANY(%s) AND scheme IN ('kind','status','rel')",
        (list(codes),))}
    note["kind_label"] = terms.get(("kind", note["kind"]))
    note["status_label"] = terms.get(("status", note["status"]))
    return {"note": note, "neighbors": [
        {**_label(other, visible[(other, None)]), "rel": relation, "rel_label": terms.get(("rel", relation)),
         "direction": direction}
        for other, relation, direction in edges if (other, None) in visible]}


def browse(conn, *, ref, revision, query, provider, agent):
    if (ref is None) == (query is None) or (revision is not None and ref is None):
        raise api.BadRequest("supply a query or an atom reference; a revision applies only to a reference")
    if ref is not None:
        try:
            if not ref.startswith("atm:"):
                raise ValueError
            ref = f"atm:{UUID(ref[4:])}"
        except ValueError:
            raise api.BadRequest("use the atm:UUID from a result or neighbor") from None
        row = _visible(conn, [(ref, revision)]).get((ref, revision))
        if row is None:
            raise api.Missing("this note is unavailable in the explorer")
        return _around(conn, ref, row)
    query = private.strip(query).strip()
    if not query:
        raise api.BadRequest("enter search words")
    found = recipes.exact_fact(conn, query, agent=agent, target="atom", statuses=list(ACTIVE), limit=50,
                               lang=lang.current(), provider=provider(), on_semantic_error="skip", log=False)
    visits = [(item["ref"], item["revision"]) for item in found["items"]]
    visible = _visible(conn, visits)
    return {"hits": [_label(ref, visible[(ref, n)]) for ref, n in visits if (ref, n) in visible][:12]}


def trail(conn, visits):
    visible = _visible(conn, visits)
    opened = [_label(ref, visible[(ref, n)]) for ref, n in visits if (ref, n) in visible]
    if not opened:
        return {"visits": [], "note": None, "neighbors": []}
    last = opened[-1]
    return {"visits": opened, **_around(conn, last["ref"], visible[(last["ref"], last["revision"])])}
