"""What leaves this computer for a cloud crystal: one function builds the body for the preview and for the sending
(specification 2026-12-23-amemo-record-versions-design, «Что уходит на сервер»; plan, decision 8).

build(conn, record, crystal=…) gives the body that leaves and what the person must see before the click:
- the body without import and origin fields of provenance (import path, vault name, origin base, hash and agent);
- refused — why the record may not leave: a private record (scope.visibility private), a record about a person
  (kind person), a <private> mark in any field, a structured reference to a personal record that does not leave
  in the same batch. These hold also when the person chose the record directly;
- new_tags — tags the cloud crystal does not use yet; files — the names of the files it cites; mentions — personal
  records named in the text (atm:/ent: references and [[Title]] links);
- digest — the digest of the body. batch() joins the digests of several records into one; the click carries it,
  and a sending whose digest differs from the preview is refused (require_digest).

Publishing uses the same function (sync.publish): the clean text becomes a local revision first, because the server
answers with the same revision id, and a revision whose hash differs would be set aside on the next pull.
"""
from __future__ import annotations

import hashlib
import re
import uuid
from collections.abc import Iterable

import psycopg
import rfc8785

from . import authorship, canon, private

# provenance fields that never leave: where the note came from on this computer and in which earlier base
IMPORT_FIELDS = ("import_source", "import_path", "import_vault", "import_hash", "import_created", "import_updated",
                 "import_url", "import_author")
DROPPED = tuple(f"provenance.{name}" for name in (*IMPORT_FIELDS, *authorship.ORIGIN_FIELDS))
REFUSALS = ("private_record", "person_record", "private_mark", "personal_reference", "no_record")
DIGEST_PREFIX = "sha256:"
_UUID_REF = re.compile(rf"\b(atm|ent):({canon.UUID7})\b")
_WIKI = re.compile(r"\[\[([^\[\]\n|#]+)(?:#[^\[\]\n|]*)?(?:\|[^\[\]\n]*)?\]\]")
MENTIONS_MAX = 50                         # names listed per record; the rest is counted


class Refused(ValueError):
    """The body may not leave: code — one of REFUSALS or preview_changed; refs — the records concerned."""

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


def body_digest(body: dict) -> str:
    """Digest of one outgoing body: sha256 of its RFC 8785 form."""
    return DIGEST_PREFIX + hashlib.sha256(rfc8785.dumps(body)).hexdigest()


def batch_digest(items: Iterable[dict]) -> str:
    """Digest of a whole sending: the record ids and the digests of their bodies, sorted by record."""
    rows = sorted([str(item["record"]), item["digest"]] for item in items)
    return DIGEST_PREFIX + hashlib.sha256(rfc8785.dumps(rows)).hexdigest()


def require_digest(expected: str | None, items: list[dict]) -> None:
    """The click carries the digest of the preview: a different one means the text changed after it was shown."""
    if not isinstance(expected, str) or expected != batch_digest(items):
        raise Refused("the text changed after the preview: look at it again before sending", code="preview_changed",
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


def build(conn: psycopg.Connection, record, *, crystal, together: Iterable = (), payload: dict | None = None) -> dict:
    """The body of one record that would leave for the cloud crystal crystal, and what the preview shows.

    record — the local id; payload — the text to send instead of the current revision (a merged text), else the
    current one. together — ids that leave in the same batch: references to them are not personal. Nothing is
    written."""
    record = uuid.UUID(str(record))
    crystal = uuid.UUID(str(crystal))
    together = {uuid.UUID(str(t)) for t in together} | {record}
    row = conn.execute("SELECT a.kind, a.crystal, c.id, c.payload FROM atom a "
                       "LEFT JOIN atom_current c ON c.atom_id = a.id WHERE a.id = %s", (record,)).fetchone()
    if row is None or (payload is None and row[3] is None):
        return {"record": record, "revision": None, "body": {}, "removed": [], "refused": ["no_record"],
                "new_tags": [], "files": [], "mentions": [], "references": [], "digest": body_digest({})}
    kind, _home, revision, current = row
    source = current if payload is None else payload
    body, removed = clean(source)
    refused: list[str] = []
    if (body.get("scope") or {}).get("visibility") == "private":
        refused.append("private_record")
    if kind == "person" or body.get("kind") == "person":
        refused.append("person_record")
    if private.marked_fields(source):
        refused.append("private_mark")
    # structured references: a record of another crystal that does not leave with this one is personal
    targets = _structured_refs(body) - together
    personal_refs = []
    if targets:
        for target, label in conn.execute(
                "SELECT a.id, c.payload FROM atom a LEFT JOIN atom_current c ON c.atom_id = a.id "
                "WHERE a.id = ANY(%s) AND a.crystal <> %s ORDER BY a.id", (sorted(targets), crystal)).fetchall():
            personal_refs.append({"ref": f"atm:{target}", "label": _label(label)})
    if personal_refs:
        refused.append("personal_reference")
    tags = sorted({t for t in body.get("tags") or [] if isinstance(t, str)})
    known = {r[0] for r in conn.execute(
        "SELECT DISTINCT t FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        "CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.payload->'tags') = 'array' "
        "THEN c.payload->'tags' ELSE '[]'::jsonb END) t WHERE a.crystal = %s AND a.id <> %s AND t = ANY(%s)",
        (crystal, record, tags)).fetchall()} if tags else set()
    objects = sorted({ref[4:] for path in ("sources[].object", "attachments[].object")
                      for _, ref in canon.values_at(body, path) if isinstance(ref, str) and ref.startswith("obj:")})
    files = [{"object": f"obj:{o}", "name": name, "kind": k} for o, name, k in conn.execute(
        "SELECT id::text, original_name, kind FROM object WHERE id::text = ANY(%s) ORDER BY id", (objects,)).fetchall()
    ] if objects else []
    return {"record": record, "revision": revision if payload is None else None, "body": body, "removed": removed,
            "refused": refused, "new_tags": [t for t in tags if t not in known], "files": files,
            "mentions": _mentions(conn, body, crystal=crystal, together=together), "references": personal_refs,
            "digest": body_digest(body)}


def _mentions(conn, body: dict, *, crystal: uuid.UUID, together: set) -> list[dict]:
    """Personal records named in the text: atm:/ent: ids and [[Title]] links whose title is the title of a personal
    record (of any crystal but the cloud one). One row per record, at most MENTIONS_MAX."""
    ids: set[uuid.UUID] = set()
    titles: set[str] = set()
    for _, text in _strings(body):
        ids |= {uuid.UUID(m.group(2)) for m in _UUID_REF.finditer(text)}
        for m in _WIKI.finditer(text):
            titles.add(m.group(1).strip().rsplit("/", 1)[-1])     # [[Folder/Note]] — the note's own name
    ids -= together | _structured_refs(body)          # structured references are checked and listed apart
    out: dict[uuid.UUID, dict] = {}
    if ids:
        for rid, payload in conn.execute(
                "SELECT a.id, c.payload FROM atom a LEFT JOIN atom_current c ON c.atom_id = a.id "
                "WHERE a.id = ANY(%s) AND a.crystal <> %s ORDER BY a.id", (sorted(ids), crystal)).fetchall():
            out[rid] = {"ref": f"atm:{rid}", "label": _label(payload), "how": "reference"}
    if titles:
        for rid, payload in conn.execute(
                "SELECT a.id, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                "WHERE a.crystal <> %s AND NOT a.id = ANY(%s) AND jsonb_typeof(c.payload->'label') = 'object' "
                # the title as typed, or in other case (lower() of the base's locale; Python's for the typed side)
                "AND EXISTS (SELECT 1 FROM jsonb_each_text(c.payload->'label') l "
                "WHERE l.value = ANY(%s) OR lower(l.value) = ANY(%s)) ORDER BY a.id LIMIT %s",
                (crystal, sorted(together), sorted(titles), sorted({t.lower() for t in titles}),
                 MENTIONS_MAX + 1)).fetchall():
            out.setdefault(rid, {"ref": f"atm:{rid}", "label": _label(payload), "how": "title"})
    return [out[k] for k in sorted(out)][:MENTIONS_MAX]


def batch(conn: psycopg.Connection, records: Iterable, *, crystal, payloads: dict | None = None) -> dict:
    """Outgoing bodies of several records that leave together, and the digest of the whole sending."""
    ids = [uuid.UUID(str(r)) for r in records]
    payloads = payloads or {}
    items = [build(conn, r, crystal=crystal, together=ids, payload=payloads.get(r)) for r in ids]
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
