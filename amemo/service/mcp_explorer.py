"""Read-only atom navigation and bounded, session-scoped activity for MCP Apps."""
from collections import OrderedDict
from importlib import resources
from threading import Lock
from uuid import UUID, uuid4

from .. import api, lang, lookup, private, recipes, search, verbatim

URI = "ui://amemo/atom-explorer-v2.html"
PREVIOUS_URI = "ui://amemo/atom-explorer-v1.html"
MIME = "text/html;profile=mcp-app"
ACTIVE = ("draft", "needs_review", "auto_verified", "verified")
MAX_READS = 20


class ReadReceipts:
    """Keep completed batches of pinned references. A panel sees its starting reads and later opens."""

    def __init__(self):
        self._reads = OrderedDict()
        self._panels = OrderedDict()
        self._sequence = 0
        self._lock = Lock()

    def issue(self, owner, visits):
        if not visits:
            return {}
        key = str(uuid4())
        with self._lock:
            self._sequence += 1
            self._reads[key] = (owner, self._sequence, tuple(visits))
            if len(self._reads) > 4096:
                self._reads.popitem(last=False)
        return {"read_id": key}

    def open(self, owner, *, live, keys):
        """Explicit receipts select the initial history. Without a trusted conversation/session, require receipts."""
        selected = set(keys) if keys is not None else None
        with self._lock:
            if selected and any(key not in self._reads or self._reads[key][0] != owner for key in selected):
                raise api.Missing("a read receipt is unavailable in this session; reopen the notes to start a new trail")
            panel = str(uuid4())
            if selected is None and not live:
                selected = set()
            view = (owner, selected, self._sequence, live)
            self._panels[panel] = view
            if len(self._panels) > 4096:
                self._panels.popitem(last=False)
            return panel, self._visits(view)

    def visits(self, owner, panel):
        with self._lock:
            view = self._panels.get(panel)
            if view is None or view[0] != owner:
                raise api.Missing("this explorer is unavailable in this session; open a new explorer")
            self._panels.move_to_end(panel)
            return self._visits(view)

    def _visits(self, view):
        owner, selected, start, live = view
        batches = []
        for key, (session, sequence, visits) in reversed(self._reads.items()):
            if owner == session and (selected is None or key in selected or (live and sequence > start)):
                batches.append(visits)
                if len(batches) == MAX_READS:
                    break
        return [visit for batch in reversed(batches) for visit in batch]


def html():
    return (resources.files("amemo.service") / "atom_explorer.html").read_text(encoding="utf-8")


def _visible(conn, visits):
    """Check both the pinned revision and current visibility before sharing any field, including titles. A cloud
    call (amemo.visibility) sees only its grant's crystals: a note of another crystal is unavailable, exactly like a
    missing one (third check NEW-4)."""
    from .. import visibility

    if not visits:
        return {}
    ids, revisions = zip(*[(ref[4:], revision) for ref, revision in dict.fromkeys(visits)])
    rows = conn.execute(
        "SELECT a.id, wanted.n, r.n, r.id, r.payload, cur.payload, a.status FROM "
        "unnest(%s::uuid[], %s::int[]) AS wanted(id,n) JOIN atom a ON a.id=wanted.id "
        "JOIN atom_current cur ON cur.atom_id=a.id JOIN atom_revision r ON r.atom_id=a.id "
        "AND r.n=coalesce(wanted.n,cur.n) WHERE a.status=ANY(%s) AND r.review_state <> 'declined' "
        "AND coalesce(cur.payload->'scope'->>'visibility','') <> 'private' "
        "AND coalesce(r.payload->'scope'->>'visibility','') <> 'private' "
        f"AND {visibility.sql('a')}", (list(ids), list(revisions), list(ACTIVE)))
    return {(f"atm:{aid}", wanted): (n, rid, payload, status) for aid, wanted, n, rid, payload, current, status in rows
            if not private.marked_fields(payload) and not private.marked_fields(current)}


def _label(ref, row):
    revision, _, payload, status = row
    return {"ref": ref, "revision": revision, "label": lang.pick(payload.get("label"), lang.current()) or ref,
            "status": status}


def _note(conn, ref, row):
    _, rid, payload, _ = row
    payload = verbatim.overlay(conn, "atom", rid, payload)
    body = (search.main_text(payload, lang.current()) or lang.pick(payload.get("summary_plain"), lang.current())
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
    if ("kind", note["kind"]) not in terms:              # a kind that only the schema of this crystal has
        terms.update({("kind", note["kind"]): label for (label,) in conn.execute(
            "SELECT c.body->'label' FROM atom a JOIN crystal_ontology o ON o.crystal=a.crystal JOIN ontology_code c "
            "ON c.snapshot=o.snapshot AND c.scheme='kind' AND c.code=%s WHERE a.id=%s", (note["kind"], ref[4:]))})
    note["kind_label"] = terms.get(("kind", note["kind"]))
    note["status_label"] = terms.get(("status", note["status"]))
    return {"note": note, "neighbors": [
        {**_label(other, visible[(other, None)]), "rel": relation, "rel_label": terms.get(("rel", relation)),
         "direction": direction}
        for other, relation, direction in edges if (other, None) in visible]}


def browse(conn, *, ref, revision, query, provider, agent, crystal=None):
    """crystal narrows a search (query) to one crystal; in a cloud call only a granted crystal is accepted
    (cloud_scope.check_inputs) and the search sees only the grant's crystals anyway (amemo.visibility)."""
    if (ref is None) == (query is None) or (revision is not None and ref is None):
        raise api.BadRequest("supply a query or an atom reference; a revision applies only to a reference")
    if crystal not in (None, "") and ref is not None:
        raise api.BadRequest("a crystal applies only to a query; an atom reference names its note already")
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
                               lang=lang.current(), provider=provider(), on_semantic_error="skip", log=False,
                               crystal=api._crystal(conn, crystal))
    visits = [(item["ref"], item["revision"]) for item in found["items"]]
    visible = _visible(conn, visits)
    return {"hits": [_label(ref, visible[(ref, n)]) for ref, n in visits if (ref, n) in visible][:12]}


def trail(conn, visits, *, details=True):
    visible = _visible(conn, visits)
    opened = [_label(ref, visible[(ref, n)]) for ref, n in visits if (ref, n) in visible]
    if not details:
        return {"visits": opened}
    if not opened:
        return {"visits": [], "note": None, "neighbors": []}
    last = opened[-1]
    return {"visits": opened, **_around(conn, last["ref"], visible[(last["ref"], last["revision"])])}
