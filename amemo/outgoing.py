"""What leaves this computer for a cloud crystal: one function builds the body for the preview and for the sending
(specification 2026-12-23-amemo-record-versions-design, «Что уходит на сервер»; plan, decision 8).

build(conn, record, crystal=…) gives what leaves with one record and what the person must see before the click:
- body — the text without import and origin fields of provenance (import path, vault name, origin base, hash and
  agent): wire() makes it, and every road that sends a record uses wire() — the first push (sync._unit_body), a
  record sent again (sync.resend_lost), a forwarded edit (forwarded);
- links — the links that leave with it (kind, target, note, qualifiers, confidence), made by link_wire() as the push
  sends them; files — the files it cites, made by object_wire() as the push sends them (name, kind, type, page
  address and the moment it was read);
- refused — why the record may not leave: a private record (scope.visibility private), a record about a person
  (kind person), a <private> mark in any field of the body, its links or its files, a structured reference to a
  personal record that does not leave in the same batch. These hold also when the person chose the record directly;
- new_tags — tags the cloud crystal does not use yet; mentions — personal records named in the text (atm:/ent:
  references, [[Title]] links and @Name, by title or another name), at most MENTIONS_MAX, mentions_total counts all;
- digest — the digest of body, links and files. batch() joins the digests of several records into one; the click
  carries it, and a sending whose digest differs from the preview is refused (require_digest: version_moved).

Publishing writes no local revision: the own row stays as it is (import path, author, verdicts, exact text, links).
Only the body on the wire differs; sync.push keeps its hash in atom_revision.origin_hash (0060), so the revision
the server returns has the same id and hash and changes nothing here.
"""
from __future__ import annotations

import hashlib
import re
import uuid
from collections.abc import Iterable

import psycopg
import rfc8785

from . import authorship, canon, link_review, private
from .sync_ids import held

# provenance fields that never leave: where the note came from on this computer and in which earlier base
IMPORT_FIELDS = ("import_source", "import_path", "import_vault", "import_hash", "import_created", "import_updated",
                 "import_url", "import_author")
DROPPED = tuple(f"provenance.{name}" for name in (*IMPORT_FIELDS, *authorship.ORIGIN_FIELDS))
REFUSALS = ("private_record", "person_record", "private_mark", "personal_reference", "no_record")
MOVED = "version_moved"                  # the text changed after the preview: nothing leaves, nothing is moved
DIGEST_PREFIX = "sha256:"
_UUID_REF = re.compile(rf"\b(atm|ent):({canon.UUID7})\b")
_WIKI = re.compile(r"\[\[([^\[\]\n|#]+?)(?:#[^\[\]\n|]*)?(?:\\?\|[^\[\]\n]*)?\]\]")
_AT = re.compile(r"(?<!\S)@([^\W_](?:[\w.-]*[^\W_])?)")      # @Name: amemo/titles.py, rule 3
MENTIONS_MAX = 50                         # names listed per record; mentions_total counts all


class Refused(ValueError):
    """The body may not leave: code — one of REFUSALS or version_moved; refs — the records concerned."""

    def __init__(self, message: str, *, code: str, refs: list[str] | None = None):
        super().__init__(message)
        self.code = code
        self.refs = refs or []


def clean(payload: dict) -> tuple[dict, list[str]]:
    """The body without the fields that never leave, and the paths of the fields that were removed. The input is
    not changed; an empty provenance goes away with its last field."""
    body = {k: v for k, v in payload.items() if k != "ref"}
    removed: list[str] = []
    provenance = body.get("provenance")
    if isinstance(provenance, dict):
        kept = {}
        for key, value in provenance.items():
            if f"provenance.{key}" in DROPPED:
                removed.append(f"provenance.{key}")
            else:
                kept[key] = value
        if kept:
            body["provenance"] = kept
        else:
            body.pop("provenance")
    return body, sorted(removed)


def wire(payload: dict) -> tuple[dict, list[str]]:
    """The body of a revision as it leaves (ids still local: sync_ids.Ids.body_out maps them), and the removed
    fields. The one function every road uses for a record's text. A document card leaves in its wire form
    (cards.wire, literature 10.3): its home fields are not listed as removed, they never leave."""
    from . import cards
    return clean(cards.wire(payload) if isinstance(payload, dict) else payload)


def body_digest(body: dict) -> str:
    """Digest of one outgoing body: sha256 of its RFC 8785 form."""
    return DIGEST_PREFIX + hashlib.sha256(rfc8785.dumps(body)).hexdigest()


def item_digest(body: dict, links: list[dict], files: list[dict]) -> str:
    """Digest of what leaves with one record: its body, its links and its files as the preview shows them."""
    return body_digest({"body": body,
                        "links": [{k: link[k] for k in ("rel", "target", *LINK_FIELDS)} for link in links],
                        # send (lit-29): whether the bytes go; a preview made before the choice has none and says yes
        "files": [{k: f[k] for k in ("object", *OBJECT_FIELDS)} | {"send": f.get("send", True)}
                  for f in files]})


def batch_digest(items: Iterable[dict]) -> str:
    """Digest of a whole sending: the record ids and the digests of their bodies, sorted by record."""
    rows = sorted([str(item["record"]), item["digest"]] for item in items)
    return DIGEST_PREFIX + hashlib.sha256(rfc8785.dumps(rows)).hexdigest()


def require_digest(expected: str | None, items: list[dict]) -> None:
    """The click carries the digest of the preview: a different one means the text changed after it was shown."""
    if not isinstance(expected, str) or expected != batch_digest(items):
        raise Refused("the text changed after the preview: look at it again before sending", code=MOVED,
                      refs=[f"atm:{item['record']}" for item in items])


def _strings(node, path: str = ""):
    """Every string of the body with its path, except reference fields (they are checked as references)."""
    if isinstance(node, dict):
        for key, value in node.items():
            yield from _strings(value, f"{path}.{key}" if path else key)
    elif isinstance(node, list):
        for i, value in enumerate(node):
            yield from _strings(value, f"{path}[{i}]")
    elif isinstance(node, str):
        yield path, node


def _structured_refs(body: dict) -> set[uuid.UUID]:
    out: set[uuid.UUID] = set()
    for path, prefixes in canon.ref_fields("atom").items():
        if "atm" not in prefixes:
            continue
        for _, ref in canon.values_at(body, path):
            m = canon.CANON_REF.fullmatch(ref) if isinstance(ref, str) else None
            if m and m.group(1) in ("atm", "ent"):
                out.add(uuid.UUID(m.group(2)))
    return out


def _label(payload) -> str:
    label = (payload or {}).get("label")
    if isinstance(label, dict):
        return next((v for v in label.values() if isinstance(v, str)), "")
    return label if isinstance(label, str) else ""


LINK_FIELDS = ("note", "qualifiers", "confidence")
OBJECT_FIELDS = ("name", "kind", "media_type", "url", "retrieved_at")


def link_wire(note, qualifiers, confidence) -> dict:
    """The fields of a link that leave besides its id, kind and ends: the push sends exactly these."""
    return {"note": note, "qualifiers": qualifiers,
            "confidence": float(confidence) if confidence is not None else None}


def object_wire(conn, object_id) -> dict | None:
    """What leaves about a file besides its id and the versions that are cited (sync._unit_body sends exactly these):
    its name, kind, media type, the address of a page and when it was read. None — no such object."""
    row = conn.execute("SELECT original_name, kind, media_type, url, retrieved_at FROM object WHERE id = %s",
                       (object_id,)).fetchone()
    if row is None:
        return None
    name, kind, media_type, url, retrieved_at = row
    return {"name": name, "kind": kind, "media_type": media_type, "url": url,
            "retrieved_at": retrieved_at.isoformat() if retrieved_at is not None else None}


def objects_of(body: dict) -> list[str]:
    """Ids of the files a body cites (sources and attachments), as text."""
    return sorted({ref[4:] for path in ("sources[].object", "attachments[].object")
                   for _, ref in canon.values_at(body, path) if isinstance(ref, str) and ref.startswith("obj:")})


def links_of(conn, record: uuid.UUID, *, crystal: uuid.UUID, together: set) -> list[dict]:
    """The live links from record that leave with it: their other end leaves in the same batch or the crystal holds
    it (sync_ids.held: a row of the crystal, or a record whose version is already there — such a link leaves with
    that wire id, so it is shown and under the digest). A link to a personal record that stays is a chain, refused
    before: sync.publish. A machine link that rests with an end out of use stays at home (link_review.shown_sql)."""
    rows = conn.execute(
        "SELECT l.rel, l.dst_atom, l.note, l.qualifiers, l.confidence, c.payload FROM link l "
        "LEFT JOIN atom_current c ON c.atom_id = l.dst_atom WHERE l.src_atom = %s AND l.retired_at IS NULL "
        f"AND {link_review.shown_sql()} ORDER BY l.rel, l.dst_atom, l.id", (record,)).fetchall()
    there = held(conn, crystal, {r[1] for r in rows} - set(together))
    return [{"rel": rel, "target": f"atm:{dst}", "label": _label(payload), **link_wire(note, q, conf)}
            for rel, dst, note, q, conf, payload in rows if dst in together or dst in there]


def files_of(conn, body: dict, choice: dict | None = None) -> list[dict]:
    """The files a body cites, with what leaves about each, and send: whether their bytes go (lit-29). choice —
    {digest: yes or no} of the publication; a digest it does not name goes, as before lit-31 shows a box. A file goes
    without bytes when every cited version of it is chosen not to."""
    out = []
    cited: dict[str, set] = {}
    for path in ("sources[]", "attachments[]"):
        for _, item in canon.values_at(body, path):
            if isinstance(item, dict) and isinstance(item.get("object"), str) and item["object"].startswith("obj:"):
                cited.setdefault(item["object"][4:], set()).add(item.get("object_version"))
    for object_id in objects_of(body):
        meta = object_wire(conn, object_id)
        if meta is None:
            continue
        versions = sorted(n for n in cited.get(object_id, ()) if isinstance(n, int))
        digests = [r[0] for r in conn.execute(
            "SELECT digest FROM object_version WHERE object_id = %s AND n = ANY(%s) AND digest IS NOT NULL "
            "ORDER BY n", (object_id, versions)).fetchall()] if versions else []
        send = not choice or not digests or any(choice.get(d, True) for d in digests)
        # digests (lit-31): the tick «Отправить» of the preview names the file by them
        out.append({"object": f"obj:{object_id}", **meta, "send": send, "digests": digests})
    return out


def refusals(conn, *, kind: str | None, source: dict, body: dict, crystal: uuid.UUID, together: set,
             links: list[dict] = (), files: list[dict] = (), person: bool = True) -> tuple[list[str], list[dict]]:
    """Why a body may not leave, and the personal records it refers to in structured fields. person — a record
    about a person is refused (a record that moves from a personal crystal; a person may keep person records in the
    cloud crystal itself, amemo/team_kinds.py)."""
    refused: list[str] = []
    if (body.get("scope") or {}).get("visibility") == "private":
        refused.append("private_record")
    if person and (kind == "person" or body.get("kind") == "person"):
        refused.append("person_record")
    if private.marked_fields(source) or private.marked_fields(list(links)) or private.marked_fields(list(files)):
        refused.append("private_mark")
    # structured references: a record of another crystal that does not leave with this one is personal, unless its
    # version is already in the crystal (sync_ids.held: it counts as published and leaves with that wire id)
    targets = _structured_refs(body) - together
    targets -= set(held(conn, crystal, targets))
    personal_refs = []
    if targets:
        for target, label in conn.execute(
                "SELECT a.id, c.payload FROM atom a LEFT JOIN atom_current c ON c.atom_id = a.id "
                "WHERE a.id = ANY(%s) AND a.crystal <> %s ORDER BY a.id", (sorted(targets), crystal)).fetchall():
            personal_refs.append({"ref": f"atm:{target}", "label": _label(label)})
    if personal_refs:
        refused.append("personal_reference")
    return refused, personal_refs


def build(conn: psycopg.Connection, record, *, crystal, together: Iterable = (), payload: dict | None = None,
          files: dict | None = None) -> dict:
    """What would leave with one record for the cloud crystal crystal, and what the preview shows.

    record — the local id; payload — the text to send instead of the current revision (a merged text), else the
    current one. together — ids that leave in the same batch: references to them are not personal. Nothing is
    written. revision — the current revision the item was built from (None for a given payload): the click is
    refused when it is no longer current."""
    record = uuid.UUID(str(record))
    crystal = uuid.UUID(str(crystal))
    together = {uuid.UUID(str(t)) for t in together} | {record}
    row = conn.execute("SELECT a.kind, a.crystal, c.id, c.payload FROM atom a "
                       "LEFT JOIN atom_current c ON c.atom_id = a.id WHERE a.id = %s", (record,)).fetchone()
    if row is None or (payload is None and row[3] is None):
        return {"record": record, "revision": None, "body": {}, "removed": [], "refused": ["no_record"],
                "new_tags": [], "files": [], "links": [], "mentions": [], "mentions_total": 0, "references": [],
                "digest": item_digest({}, [], [])}
    kind, _home, revision, current = row
    source = current if payload is None else payload
    body, removed = wire(source)
    links = links_of(conn, record, crystal=crystal, together=together)
    files = files_of(conn, body, files)
    refused, personal_refs = refusals(conn, kind=kind, source=source, body=body, crystal=crystal, together=together,
                                      links=links, files=files)
    tags = sorted({t for t in body.get("tags") or [] if isinstance(t, str)})
    known = {r[0] for r in conn.execute(
        "SELECT DISTINCT t FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        "CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.payload->'tags') = 'array' "
        "THEN c.payload->'tags' ELSE '[]'::jsonb END) t WHERE a.crystal = %s AND a.id <> %s AND t = ANY(%s)",
        (crystal, record, tags)).fetchall()} if tags else set()
    mentions, total = _mentions(conn, body, crystal=crystal, together=together)
    return {"record": record, "revision": revision if payload is None else None, "body": body, "removed": removed,
            "refused": refused, "new_tags": [t for t in tags if t not in known], "files": files, "links": links,
            "mentions": mentions, "mentions_total": total, "references": personal_refs,
            "digest": item_digest(body, links, files)}


def _mentions(conn, body: dict, *, crystal: uuid.UUID, together: set) -> tuple[list[dict], int]:
    """Personal records named in the text: atm:/ent: ids, [[Title]] links and @Name whose name is the title or
    another name (alias) of a personal record (of any crystal but the cloud one). One row per record, at most
    MENTIONS_MAX, and the number of all."""
    from . import names

    ids: set[uuid.UUID] = set()
    titles: set[str] = set()
    for _, text in _strings(body):
        ids |= {uuid.UUID(m.group(2)) for m in _UUID_REF.finditer(text)}
        for m in _WIKI.finditer(text):
            title = m.group(1).strip()
            if not title.startswith(("atm:", "ent:")):     # an address was counted by _UUID_REF
                titles.add(title.rsplit("/", 1)[-1])       # [[Folder/Note]] — the note's own name
        titles |= {m.group(1) for m in _AT.finditer(text)}
    ids -= together | _structured_refs(body)          # structured references are checked and listed apart
    out: dict[uuid.UUID, dict] = {}
    if ids:
        for rid, payload in conn.execute(
                "SELECT a.id, c.payload FROM atom a LEFT JOIN atom_current c ON c.atom_id = a.id "
                "WHERE a.id = ANY(%s) AND a.crystal <> %s ORDER BY a.id", (sorted(ids), crystal)).fetchall():
            out[rid] = {"ref": f"atm:{rid}", "label": _label(payload), "how": "reference"}
    if titles:
        typed = sorted(titles)
        lowered = sorted({t.lower() for t in titles})
        keys = sorted({f"n:{names.norm(t)}" for t in titles if names.norm(t)})
        # a title or another name (aliases) as typed or in other case (lower() of the base's locale; Python's for
        # the typed side); record_name also finds the names of kinds that name a thing as names.norm compares them
        for rid, payload in conn.execute(
                "SELECT a.id, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                "WHERE a.crystal <> %(c)s AND NOT a.id = ANY(%(t)s) AND (EXISTS (SELECT 1 FROM jsonb_each_text("
                "CASE WHEN jsonb_typeof(c.payload->'label') = 'object' THEN c.payload->'label' ELSE '{}'::jsonb END) l "
                "WHERE l.value = ANY(%(typed)s) OR lower(l.value) = ANY(%(lower)s)) "
                "OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.payload->'aliases') = "
                "'array' THEN c.payload->'aliases' ELSE '[]'::jsonb END) al "
                "WHERE al = ANY(%(typed)s) OR lower(al) = ANY(%(lower)s)) "
                "OR a.id IN (SELECT k.record_id FROM record_name k WHERE k.key = ANY(%(keys)s))) ORDER BY a.id",
                {"c": crystal, "t": sorted(together), "typed": typed, "lower": lowered, "keys": keys}).fetchall():
            out.setdefault(rid, {"ref": f"atm:{rid}", "label": _label(payload), "how": "title"})
    for rid in held(conn, crystal, out):           # its version is already in the crystal: not a personal record
        out.pop(rid)
    rows = [out[k] for k in sorted(out)]
    return rows[:MENTIONS_MAX], len(rows)


def batch(conn: psycopg.Connection, records: Iterable, *, crystal, payloads: dict | None = None,
          documents: Iterable = (), files: dict | None = None) -> dict:
    """Outgoing bodies of several records that leave together, and the digest of the whole sending.

    files — {digest: yes or no}: whether the bytes of a file go (lit-29); unnamed — yes.
    documents — own cards the records cite that leave as copies (cards.publish_copy, literature 10.8): each is an item
    with document: True, its wire body, no links (a copy leaves without them) and the fields that stay at home
    (stays); references to them are not personal."""
    from . import cards

    ids = [uuid.UUID(str(r)) for r in records]
    docs = sorted({uuid.UUID(str(d)) for d in documents} - set(ids), key=str)
    payloads = payloads or {}
    together = [*ids, *docs]
    items = [build(conn, r, crystal=crystal, together=together, payload=payloads.get(r), files=files) for r in ids]
    for d in docs:
        item = build(conn, d, crystal=crystal, together=together, files=files)
        own = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (d,)).fetchone()
        items.append({**item, "links": [], "document": True, "stays": cards.stays(own[0] if own else {}),
                      "digest": item_digest(item["body"], [], item["files"])})
    return {"items": items, "digest": batch_digest(items)}


def require_allowed(items: list[dict]) -> None:
    """Refuse a sending in which any record may not leave; the first reason names the code."""
    for code in REFUSALS:
        refs = [f"atm:{item['record']}" for item in items if code in item["refused"]]
        if refs:
            raise Refused(_MESSAGES[code] + ": " + ", ".join(refs), code=code, refs=refs)


_MESSAGES = {
    "private_record": "private records never leave this computer",
    "person_record": "records about a person never leave this computer",
    "private_mark": "the text holds a <private> mark: remove the private part first",
    "personal_reference": "the record refers to personal records that do not leave with it",
    "no_record": "no such record",
}


def as_json(item: dict) -> dict:
    """One outgoing item for an HTTP answer: ids as strings."""
    return {**item, "record": f"atm:{item['record']}",
            "revision": str(item["revision"]) if item["revision"] is not None else None}


def message(code: str) -> str:
    return _MESSAGES.get(code, code)


def _strip(value, path: str, removed: list[str]):
    """A copy of a JSON value without the parts in <private>…</private>; the path of every changed string in
    removed. A field name with the mark is refused: what is hidden in a name cannot be cut out."""
    if isinstance(value, str):
        out = private.strip(value)
        if out != value:
            removed.append(path)
        return out
    if isinstance(value, list):
        return [_strip(v, f"{path}[{i}]", removed) for i, v in enumerate(value)]
    if isinstance(value, dict):
        out = {}
        for key, v in value.items():
            if isinstance(key, str) and private.marked(key):
                raise Refused("a field name holds a <private> mark: remove it first", code="private_mark")
            out[key] = _strip(v, f"{path}.{key}" if path else str(key), removed)
        return out
    return value


def forwarded(path: str, body):
    """The body of an action forwarded to the server (sync.forward: an edit of a record the server knows, a review
    decision with its note and choices, a merge, «these are different», a link): every string without its
    <private> part, and the text of a proposed revision as wire() makes it. A private record is refused. Returns
    the body and private_removed warnings in the form of api.submit."""
    removed: list[str] = []
    out = _strip(body, "", removed) if body is not None else None
    if path.rstrip("/").endswith("/submit") and isinstance(out, dict) and isinstance(out.get("proposals"), list):
        proposals = []
        for i, proposal in enumerate(out["proposals"]):
            payload = proposal.get("payload") if isinstance(proposal, dict) else None
            if isinstance(payload, dict):
                if (payload.get("scope") or {}).get("visibility") == "private":
                    raise Refused(_MESSAGES["private_record"] + f": proposals[{i}]", code="private_record",
                                  refs=[f"atm:{proposal.get('record_id')}"] if proposal.get("record_id") else [])
                text = wire(payload)[0]
                if "ref" in payload:                   # @name of a record of the batch stays: it names, not a field
                    text["ref"] = payload["ref"]
                proposal = {**proposal, "payload": text}
            proposals.append(proposal)
        out = {**out, "proposals": proposals}
    warnings = [{"code": "private_removed", "severity": "warning", "ref": "", "path": p,
                 "message": "What was hidden in <private>…</private> is cut out: it did not leave this computer"}
                for p in removed]
    return out, warnings
