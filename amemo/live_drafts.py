"""The unsaved shared text on this computer (spec 2026-12-24-amemo-live-editing-design, «Черновик и разрывы»).

One file per record: <state>/live/<record>.json, mode 0600, {crystal, room, key, base {id, n}, payload, slot, version,
dirty, left, at}. It is in no database, search, backup, selection or log. While it lies there, any edit of this
record from this computer goes out without a signature (the text was written with others).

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

from . import private

MAX = 1 << 20                                   # bytes of one draft file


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


def save(state: Path, ref, body) -> dict:
    if not isinstance(body, dict) or not isinstance(body.get("payload"), dict):
        raise DraftError(400, "bad_request", "payload: the body of the draft is required")
    if private.marked_fields(body["payload"]):
        raise DraftError(422, "private_mark", "a private mark cannot go into a shared text")
    keep = {k: body.get(k) for k in ("crystal", "room", "key", "base", "payload", "slot", "version", "dirty",
                                     "left", "at")}
    keep["ref"] = f"atm:{_id(ref)}"
    text = json.dumps(keep, ensure_ascii=False, separators=(",", ":"))
    if len(text.encode("utf-8")) > MAX:
        raise DraftError(413, "too_large", f"a draft of at most {MAX} bytes")
    target = path(state, ref)
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temp = target.with_suffix(".tmp")
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(temp, target)
    return keep


def load(state: Path, ref) -> dict | None:
    try:
        return json.loads(path(state, ref).read_text("utf-8"))
    except (OSError, ValueError):
        return None


def delete(state: Path, ref) -> bool:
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
            "AND (together->>'version')::bigint >= %s LIMIT 1", (record, room, version)).fetchone()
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
        if done(conn, draft):
            file.unlink(missing_ok=True)
            continue
        label = (draft.get("payload") or {}).get("label")
        out.append({"ref": draft.get("ref"), "crystal": draft.get("crystal"), "label": label, "at": draft.get("at")})
    return out
