"""Private, local attachments. A turn keeps receipts only. One picture upload serves one exchange."""
from __future__ import annotations

import json
import re
import shutil
import time
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

from .. import private, sources
from . import chat

LIMIT = 20 << 20
PICTURE = 5 << 20
PICTURES = 7_000_000
COUNT = 5
TEXT = 40_000
DAY = 86400
MIME = {
    "png": "image/png", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
    "txt": "text/plain", "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}
OFFICE = {"word/document.xml": "docx", "xl/workbook.xml": "xlsx", "ppt/presentation.xml": "pptx"}


def ids(raw):
    if not isinstance(raw, list):
        raise chat.ChatError(400, "bad_request", "expected a list of file ids")
    if len(raw) > COUNT:
        raise chat.ChatError(409, "too_many_files", "five files at most")
    result = [str(chat._uuid(value, "file")) for value in raw]
    if len(set(result)) != len(result):
        raise chat.ChatError(400, "bad_request", "duplicate file id")
    return result


def detect(path):
    with path.open("rb") as f:
        header = f.read(12)
    if header.startswith(b"%PDF-"):
        return "pdf"
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if header.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if header.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if header.startswith(b"RIFF") and header[8:] == b"WEBP":
        return "webp"
    if header.startswith(b"PK\x03\x04"):
        with zipfile.ZipFile(path) as archive:
            parts = archive.infolist()
            if len(parts) <= 10000 and sum(part.file_size for part in parts) <= 64 << 20:
                kinds = [kind for name, kind in OFFICE.items() if name in archive.NameToInfo]
                if len(kinds) == 1:
                    return kinds[0]
        raise ValueError
    return "txt"


def extract(path, kind):
    if kind == "txt":
        text = path.read_text(encoding="utf-8-sig")
        if re.search(r"[\x00-\x08\x0b\x0e-\x1f\x7f]", text):
            raise ValueError
        if text.count("\f") > 10000:
            raise ValueError
        pages = text.split("\f")
    elif kind == "pdf":
        # Read the text layer even on short pages. OCR of a scan cannot reliably preserve private markers.
        import pymupdf

        pages, length = [], 0
        with pymupdf.open(path) as document:
            if len(document) > 10000:
                raise ValueError
            for page in document:
                text = page.get_text()
                length += len(text)
                if length > LIMIT:
                    raise ValueError
                pages.append(text)
    else:
        pages = sources.extract_text(path, "." + kind).pages
    if not pages or not any(p.strip() for p in pages):
        raise chat.ChatError(422, "no_text", "the file has no text")
    pages = private.strip_pages(pages)
    # Plain text has no physical pages. Split it only after removing private spans.
    if kind == "txt":
        pages = [p[i:i + 8000] for p in pages for i in range(0, max(1, len(p)), 8000)]
    public = [{"n": i, "text": p} for i, p in enumerate(pages, 1) if p.strip()]
    if not public:
        raise chat.ChatError(422, "private_only", "all text is marked private")
    if len(public[0]["text"]) > TEXT:
        raise chat.ChatError(422, "page_too_long", "the first page exceeds the text limit")
    return public


def save(folder: Path, login, filename):
    path = folder / "data"
    size = path.stat().st_size
    if size > LIMIT:
        raise chat.ChatError(413, "too_large", "file over 20 MB")
    try:
        kind = detect(path)
        picture = MIME[kind].startswith("image/")
        if picture and size > PICTURE:
            raise chat.ChatError(413, "too_large", "picture over 5 MB", limit=5)
        pages = [] if picture else extract(path, kind)
    except chat.ChatError:
        raise
    except Exception:
        # A parser error can quote the document or a path.
        raise chat.ChatError(415, "unsupported_file", "this file cannot be read") from None
    name = re.split(r"[/\\]", (filename or b"").decode("utf-8", "replace"))[-1]
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip()[:255] or kind
    meta = {"id": folder.name, "name": name, "kind": "image" if picture else "text", "type": MIME[kind],
            "size": size, "pages": len(pages)}
    if pages:
        (folder / "text.json").write_text(json.dumps(pages, ensure_ascii=False), encoding="utf-8")
    (folder / "meta.json").write_text(json.dumps({"owner": login, **meta}), encoding="utf-8")
    return meta


def _missing(folder):
    return chat.ChatError(404, "file_gone", "the file is not on this computer", file_id=folder.name)


def _meta(folder, login):
    try:
        if folder.parent.parent.is_symlink() or folder.parent.is_symlink() or folder.is_symlink() or any(
                (folder / f).is_symlink() for f in ("meta.json", "data", "text.json", "sent")):
            raise _missing(folder)
        meta = json.loads((folder / "meta.json").read_text(encoding="utf-8"))
        if meta.pop("owner") != login or meta["id"] != folder.name or not (folder / "data").is_file():
            raise _missing(folder)
        return meta
    except (OSError, KeyError, ValueError, TypeError, AttributeError):
        raise _missing(folder) from None


def _lock(conn):
    # A short lock only while linking, unlinking or sweeping. Never while a client works.
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended('chat-files', 0))")


def _used(conn):
    return {row[0] for row in conn.execute(
        "SELECT f->>'id' FROM agent_chat_turn t CROSS JOIN LATERAL jsonb_array_elements(t.files) f "
        "UNION SELECT f->>'id' FROM catalyst_turn_job t CROSS JOIN LATERAL jsonb_array_elements(t.files) f")}


def sweep(conn, root, removed=()):
    """Also collect a crash before meta.json, and a text whose last thread was pruned."""
    if root.parent.is_symlink() or root.is_symlink() or not root.is_dir():
        return
    with conn.transaction():
        _lock(conn)
        used = _used(conn)
        try:
            folders = list(root.iterdir())
        except OSError:
            return
        for folder in folders:
            if folder.is_symlink() or not folder.is_dir():
                continue
            if not re.fullmatch(r"[a-f0-9-]{36}|run-[a-zA-Z0-9_-]+", folder.name):
                continue
            try:
                unknown = folder / "unknown"
                if folder.name in used:
                    unknown.unlink(missing_ok=True)
                    continue
                if folder.name in removed:
                    shutil.rmtree(folder)
                    continue
                # A restored database may know fewer turns. Start the grace period when we notice the loss.
                if (folder / "sent").is_file():
                    if not unknown.exists():
                        unknown.touch(exist_ok=False)
                        continue
                    since = unknown.lstat().st_mtime
                else:
                    since = folder.stat().st_mtime
                if since < time.time() - DAY:
                    shutil.rmtree(folder)
            except OSError:
                continue


def download(root, login, key):
    folder = root / str(chat._uuid(key, "file"))
    meta = _meta(folder, login)
    try:
        return meta, (folder / "data").read_bytes()
    except OSError:
        raise _missing(folder) from None


def remove(conn, root, login, key):
    folder = root / str(chat._uuid(key, "file"))
    with conn.transaction():
        _lock(conn)
        _meta(folder, login)
        if folder.name in _used(conn):
            raise chat.ChatError(409, "file_sent", "this file belongs to a conversation")
        shutil.rmtree(folder)


def same_files(root, login, receipts, keys):
    """Pictures are consumed on each attempt. A retry may replace only those ids, in place."""
    if len(receipts) != len(keys):
        return False
    for receipt, key in zip(receipts, keys, strict=True):
        if receipt["id"] == key:
            continue
        if receipt["kind"] != "image" or not root or _meta(root / key, login)["kind"] != "image":
            return False
    return True


def forget_pictures(root, login, raw):
    """Even a rejected question consumes its staged pictures. Never act on another login's ids."""
    if root is None or not isinstance(raw, list):
        return
    for value in raw:
        try:
            folder = root / str(chat._uuid(value, "file"))
            if _meta(folder, login)["kind"] == "image":
                shutil.rmtree(folder, ignore_errors=True)
        except chat.ChatError:
            continue


def available(root, login, receipts):
    for receipt in receipts or ():
        if receipt["kind"] == "text":
            try:
                _meta(root / str(chat._uuid(receipt["id"], "file")), login)
            except chat.ChatError:
                receipt["missing"] = True


def budget(documents, *, room=None):
    """Round robin, always a prefix of each document. One oversized page cannot starve the next file."""
    left = TEXT
    active = list(documents)
    while active:
        again = []
        for doc in active:
            page = doc["pages"][doc["read"]]
            size = len(json.dumps(page, ensure_ascii=False).encode()) + 2 if room is not None else 0
            if len(page["text"]) > left or (room is not None and size > room):
                if not doc["read"]:
                    raise chat.ChatError(422, "page_too_long", "the first pages exceed the text limit")
                continue
            if room is not None:
                room -= size
            left -= len(page["text"])
            doc["read"] += 1
            if doc["read"] < len(doc["pages"]):
                again.append(doc)
        active = again
    for doc in documents:
        del doc["pages"][doc["read"]:]


@dataclass
class Attachments:
    receipts: list = field(default_factory=list)
    documents: list = field(default_factory=list)
    pictures: list = field(default_factory=list)


def load(conn, root, login, keys, *, pictures=False, scoped=False):
    """Within the transaction that keeps the question. Jobs re-read only the ids on their own linked turn."""
    result = Attachments()
    if keys == []:
        return result
    _lock(conn)
    try:
        return _load(root, login, ids(keys), pictures, scoped, result)
    except OSError:
        raise _missing(root / str(keys[len(result.receipts)])) from None


def mark_sent(conn, root, receipts):
    # A rejected request leaves its uploads reusable. A nested retry already has a committed receipt.
    if not receipts or conn.info.transaction_status:
        return
    for receipt in receipts:
        if receipt["kind"] == "text":
            try:
                (root / receipt["id"] / "sent").touch(exist_ok=False)
            except OSError:
                pass  # The committed row, not this marker, protects the file from a sweep.


def _load(root, login, keys, pictures, scoped, result):
    picture_bytes = 0
    for key in keys:
        folder = root / key
        meta = _meta(folder, login)
        if meta["kind"] == "image":
            if not pictures:
                raise chat.ChatError(422, "file_scoped" if scoped else "file_no_images", "cannot send a picture")
            data = (folder / "data").read_bytes()
            picture_bytes += len(data)
            if picture_bytes > PICTURES:
                raise chat.ChatError(413, "pictures_too_large", "pictures exceed 7 MB together")
            result.pictures.append((meta["type"], data))
            shutil.rmtree(folder)
            # No name, size, path or bytes in history, including on failure.
            result.receipts.append({"id": key, "kind": "image"})
        else:
            try:
                pages = json.loads((folder / "text.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                raise _missing(folder) from None
            result.documents.append({"name": private.strip(meta["name"]), "pages": pages,
                                     "read": 0, "total": len(pages)})
            result.receipts.append({**meta, "total": len(pages)})
    budget(result.documents)
    docs = iter(result.documents)
    for receipt in result.receipts:
        if receipt["kind"] == "text":
            receipt["read"] = next(docs)["read"]
    return result
