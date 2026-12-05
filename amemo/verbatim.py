"""Exact strings of a revision beside its canonical body (legacy requirement L1, migration 0018_verbatim).

The canonical body (amemo.canon, rules c1) keeps every string in NFC: content_hash, search keys, older backups and
bundles depend on it, and it does not change. The author's own code points are kept apart: a string of the
submitted payload whose NFC form is the body value at the same path, but which is not itself in NFC (for example
"e" followed by U+0301), goes into revision_verbatim under that path. Whitespace, case, spelling and language need
nothing here: the canonical form already keeps them as typed.

  collect(original, body) — {path: exact string} for the strings of `original` that NFC changed; {} — nothing.
  apply(body, strings) — a copy of the body with those strings put back where they still match the body.
  load(conn, target, revision_ids) — revision id → stored strings.
  store(conn, target, revision_id, strings) — keep the strings of a new revision (nothing to keep — no row).
  overlay(conn, target, revision_id, body) — load + apply for one revision.

Readers that show or hand a record back for editing apply the strings (api.record, the revision history, bundle
export); the full editor then sends the exact text back, and the next revision keeps it again. A string is put
back only when its NFC equals the body value at that path, so the stored strings can never change what a record
says, and a damaged or unrelated row is ignored.

Paths name dictionary keys with dots and list positions with [i]: "body.ru", "sources[0].quote". Keys that are not
in NFC are not tracked (the canonical body has no such keys).
"""
from __future__ import annotations

import re
import unicodedata
import uuid
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

_STEP = re.compile(r"\.?([^.\[\]]+)|\[(\d+)\]")


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def collect(original: Any, body: Any) -> dict[str, str]:
    """Strings of `original` (the payload as submitted, references resolved) that NFC changed, by their path in
    the canonical `body`. A string that ends up elsewhere in the body, or not at all, is not kept."""
    out: dict[str, str] = {}

    def walk(orig: Any, canon_value: Any, where: str) -> None:
        if isinstance(canon_value, str):
            if isinstance(orig, str) and orig != canon_value and _nfc(orig) == canon_value:
                out[where] = orig
        elif isinstance(canon_value, dict) and isinstance(orig, dict):
            by_nfc = {_nfc(k): v for k, v in orig.items() if isinstance(k, str)}
            for key, item in canon_value.items():
                if key in by_nfc and not set(key) & set(".[]"):     # such a key cannot be named in a path
                    walk(by_nfc[key], item, f"{where}.{key}" if where else key)
        elif isinstance(canon_value, list) and isinstance(orig, list) and len(orig) == len(canon_value):
            for i, (o, c) in enumerate(zip(orig, canon_value)):
                walk(o, c, f"{where}[{i}]")

    walk(original, body, "")
    return out


def _steps(path: str) -> list[str | int] | None:
    steps: list[str | int] = []
    at = 0
    for m in _STEP.finditer(path):
        if m.start() != at:
            return None
        steps.append(m.group(1) if m.group(1) is not None else int(m.group(2)))
        at = m.end()
    return steps if steps and at == len(path) else None


def apply(body: Any, strings: dict | None) -> Any:
    """A copy of `body` with each exact string at its path, where NFC of the string equals the value there.
    The input is not changed; nothing to apply — the same object."""
    if not strings or not isinstance(strings, dict) or not isinstance(body, dict):
        return body
    import copy
    out = copy.deepcopy(body)
    for path, exact in strings.items():
        steps = _steps(path) if isinstance(path, str) else None
        if not steps or not isinstance(exact, str):
            continue
        node: Any = out
        for step in steps[:-1]:
            if isinstance(step, int):
                node = node[step] if isinstance(node, list) and step < len(node) else None
            else:
                node = node.get(step) if isinstance(node, dict) else None
            if node is None:
                break
        last = steps[-1]
        if isinstance(last, int):
            ok = isinstance(node, list) and last < len(node) and isinstance(node[last], str)
        else:
            ok = isinstance(node, dict) and isinstance(node.get(last), str)
        if ok and _nfc(exact) == node[last]:
            node[last] = exact
    return out


def load(conn: psycopg.Connection, target: str, revision_ids) -> dict[uuid.UUID, dict]:
    ids = [r if isinstance(r, uuid.UUID) else uuid.UUID(str(r)) for r in revision_ids if r is not None]
    if not ids:
        return {}
    rows = conn.execute("SELECT revision_id, strings FROM revision_verbatim WHERE target = %s AND revision_id = ANY(%s)",
                        (target, ids)).fetchall()
    return {r[0]: r[1] for r in rows}


def store(conn: psycopg.Connection, target: str, revision_id: uuid.UUID, strings: dict[str, str]) -> None:
    if strings:
        conn.execute("INSERT INTO revision_verbatim (revision_id, target, strings) VALUES (%s, %s, %s)",
                     (revision_id, target, Jsonb(strings)))


def overlay(conn: psycopg.Connection, target: str, revision_id, body: Any) -> Any:
    if revision_id is None:
        return body
    return apply(body, load(conn, target, [revision_id]).get(
        revision_id if isinstance(revision_id, uuid.UUID) else uuid.UUID(str(revision_id))))


def payloads(conn: psycopg.Connection, target: str, revision_id, payload: Any) -> list[Any]:
    """The bodies whose text quote offsets may index: the exact one (what public reads show) first, then the
    canonical one when it differs. Offsets recorded before exact reads existed index the canonical text and stay
    valid; new ones index the exact text."""
    exact = overlay(conn, target, revision_id, payload)
    return [exact] if exact is payload or exact == payload else [exact, payload]


def quote_at(conn: psycopg.Connection, target: str, revision_id, payload: Any, render, start: int, stop: int,
             quote: str) -> bool:
    """quote sits at [start:stop] of render(body) for the exact or the canonical body of this revision."""
    return any(0 <= start < stop <= len(text) and text[start:stop] == quote
               for text in (render(p) for p in payloads(conn, target, revision_id, payload)))
