"""The unsaved shared text on this computer (spec 2026-12-24-amemo-live-editing-design, «Черновик и разрывы»).

One file per record: <state>/live/<record>.json, mode 0600, {crystal, room, key, origin, base {id, n}, payload, state,
synced, slot, version, dirty, left, at}. state is the whole Yjs document (base64): with it the text goes back into the
room exactly, each letter once; payload is the same text to read, to copy and for the rule below. synced is the text
the server is known to have, given only when something here is unsent. It is in no database, search, backup, selection
or log. While it lies there, any edit of this record from this computer goes out without a signature (the text was
written with others).

A new copy of the same lineage (origin) is joined with the kept one, never put in its place. A copy of another lineage
does not replace unsent text (409 other_text).

A draft is deleted by one rule, the same as the app's:
1. the record has a revision with together.room equal to the draft's room and together.version not below the draft's
   last confirmed version, and nothing is unsent (dirty, or an own value of «Не вошло» still unchosen); or
2. the body of the draft equals the current revision (version key); or
3. the person pressed «Удалить» (DELETE).
Versions compare only inside one room: a room made again has another id, so its writing deletes no older draft.
"""
from __future__ import annotations

import json
import os
import uuid
from pathlib import Path

import pycrdt

from . import limits, live_room, private

MAX = 3 << 20                                   # bytes of one draft file


class DraftError(Exception):
    def __init__(self, status: int, code: str, detail: str):
        super().__init__(detail)
        self.status, self.code = status, code


def _id(ref) -> str:
    try:
        return str(uuid.UUID(str(ref).split(":", 1)[-1]))
    except ValueError:
        raise DraftError(400, "bad_request", "ref: the id of a record") from None


def folder(state: Path) -> Path:
    return Path(state) / "live"


def path(state: Path, ref) -> Path:
    return folder(state) / f"{_id(ref)}.json"


KEYS = ("crystal", "room", "key", "origin", "base", "payload", "state", "synced", "slot", "version", "dirty", "left",
        "at")


def save(state: Path, ref, body) -> dict:
    if not isinstance(body, dict) or not isinstance(body.get("payload"), dict):
        raise DraftError(400, "bad_request", "payload: the body of the draft is required")
    try:
        doc = live_room.unb64(body.get("state"), "state", limits.LIVE_DOC)
        text = live_room.text_of(doc)
    except live_room.Refused as e:
        raise DraftError(e.status, "bad_request" if e.status == 400 else e.code, str(e)) from None
    except Exception:                             # noqa: BLE001 — whatever the library says: not a document
        raise DraftError(400, "bad_request", "state: not a Yjs document") from None
    if private.marked_fields(body["payload"]) or private.marked(text):
        raise DraftError(422, "private_mark", "a private mark cannot go into a shared text")
    keep = {k: body.get(k) for k in KEYS}
    old = load(state, ref)
    if old is not None:
        if old.get("origin") == keep["origin"]:
            keep = _join(keep, old, doc, text)
        elif old.get("dirty"):
            raise DraftError(409, "other_text", "another unsaved text of this record is kept here")
    keep["ref"] = f"atm:{_id(ref)}"
    out = json.dumps(keep, ensure_ascii=False, separators=(",", ":"))
    if len(out.encode("utf-8")) > MAX:
        raise DraftError(413, "too_large", f"a draft of at most {MAX} bytes")
    target = path(state, ref)
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temp = target.with_suffix(".tmp")
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(out)
    os.replace(temp, target)
    return keep


def _join(keep: dict, old: dict, doc: bytes, text: str) -> dict:
    """The kept document may hold letters the new one lacks (a second tab, a page closed before the server had them).
    A copy that adds nothing to the kept one changes nothing: an older one must not make the kept one look written
    (its version, read-15 live-server-4). Two copies with letters of their own are joined, and the draft is unsent."""
    try:
        there = live_room.unb64(old["state"], "state", limits.LIVE_DOC)
        both = pycrdt.merge_updates(there, doc)
        was, joined = live_room.text_of(there), live_room.text_of(both)
    except Exception:                             # noqa: BLE001 — a kept file that cannot be read holds nothing
        return keep
    if joined == text and (joined != was or not _later(old, keep)):
        return keep
    if joined == was:
        return {k: old.get(k) for k in KEYS}
    last, slot = (old, old.get("slot")) if _later(old, keep) else (keep, keep.get("slot"))
    payload = last.get("payload") if isinstance(last.get("payload"), dict) else {}
    body = payload.get("body") if isinstance(payload.get("body"), dict) else {}
    known = last.get("synced") if last.get("dirty") else was if last is old else text
    return {**{k: last.get(k) for k in KEYS}, "state": live_room.b64(both), "dirty": True,
            "synced": known if isinstance(known, str) else None,
            "payload": {**payload, "body": {**body, slot or "ru": joined}}}


def _later(a: dict, b: dict) -> bool:
    """a is a later copy than b: by the version inside one room, else by the clock of this computer."""
    va, vb = a.get("version"), b.get("version")
    if a.get("room") == b.get("room") and isinstance(va, int) and isinstance(vb, int) and va != vb:
        return va > vb
    return str(a.get("at") or "") > str(b.get("at") or "")


def load(state: Path, ref) -> dict | None:
    """The kept draft; None without one, and for a file without its document (nothing can come back from it)."""
    try:
        draft = json.loads(path(state, ref).read_text("utf-8"))
    except (OSError, ValueError):
        return None
    return draft if isinstance(draft, dict) and isinstance(draft.get("state"), str) else None


def delete(state: Path, ref, origin: str | None = None) -> bool:
    """origin — only the draft of that lineage: a text that was just saved never takes another one with it."""
    if origin is not None and (load(state, ref) or {}).get("origin", origin) != origin:
        return False
    try:
        path(state, ref).unlink()
        return True
    except FileNotFoundError:
        return False


def held(state: Path, ref) -> bool:
    """A draft of a shared text lies here: an edit of this record goes out without a signature."""
    return path(state, ref).is_file()


def done(conn, draft: dict) -> bool:
    """Rules 1 and 2 of the deletion."""
    from .versions import content
    try:
        record = _id(draft.get("ref"))
    except DraftError:
        return False
    room, version = draft.get("room"), draft.get("version")
    if isinstance(room, str) and isinstance(version, int) and not draft.get("dirty") and not draft.get("left"):
        hit = conn.execute(
            "SELECT 1 FROM atom_revision WHERE atom_id = %s AND together->>'room' = %s "
            "AND (together->>'version')::bigint >= %s AND together->'alone' IS NULL LIMIT 1",
            (record, room, version)).fetchone()
        if hit:
            return True
    row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record,)).fetchone()
    payload = draft.get("payload")
    return bool(row) and isinstance(payload, dict) and content.version_key(payload) == content.version_key(row[0])


def kept(conn, state: Path, ref) -> dict | None:
    """The draft of one record, the rule of deletion applied first: a draft that is done is deleted and not given
    (read-6 live-moved-3: the text saved together came back as «Есть незаписанный текст»)."""
    draft = load(state, ref)
    if draft is not None and done(conn, draft):
        delete(state, ref)
        return None
    return draft


def listing(conn, state: Path) -> list[dict]:
    """Every draft here, the rule of deletion applied on the way."""
    out = []
    for file in sorted(folder(state).glob("*.json")) if folder(state).is_dir() else []:
        try:
            draft = json.loads(file.read_text("utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(draft, dict) or not isinstance(draft.get("state"), str):
            continue
        if done(conn, draft):
            file.unlink(missing_ok=True)
            continue
        label = (draft.get("payload") or {}).get("label")
        out.append({"ref": draft.get("ref"), "crystal": draft.get("crystal"), "label": label, "at": draft.get("at")})
    return out
