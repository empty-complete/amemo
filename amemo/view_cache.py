"""Кэш просмотра: байты файла облачного кристалла, полученные по «Открыть» (lit-31; литература 10.7).

Это не копия: файлы лежат в папке состояния (view-cache/<hex отпечатка>), всего не больше LIMIT, и старые уходят
первыми. «Хранить копию» делает из них копию в хранилище (copies.keep читает байты отсюда через objects.locate), и
кэш их отпускает. trim трогает только эту папку: копию, которую человек попросил хранить, он не убирает никогда.
Файл с сервера сверяется со своим отпечатком раньше, чем его откроют; другой файл не сохраняется.

  configure(state) — папка состояния службы.
  file_of(digest) — байты из кэша или None (objects.locate смотрит и сюда).
  open_(conn, remote, digest, transport=…) — «Открыть»: байты из кэша или с сервера; Path. Забрали или закрыли —
    ViewError taken или closed.
  trim(conn, limit=LIMIT, keep=()) — отпустить старые файлы, пока всё не уместится в limit.
  drop(conn, digest) — отпустить файл (забранный автором, ставший копией)."""
from __future__ import annotations

import hashlib
import os
import tempfile
from pathlib import Path

import psycopg

LIMIT = 1 << 30                       # 1 ГБ на все файлы кэша (литература 10.7)

_ROOT: list[Path] = []


class ViewError(ValueError):
    """taken — автор забрал файл или он не был отправлен; closed — сервер не даёт файл этому человеку; other_file —
    байты с сервера не того отпечатка; too_large — файл больше кэша; offline — нет связи."""

    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.code = code


def configure(state: Path | None) -> None:
    _ROOT[:] = [Path(state)] if state is not None else []


def root() -> Path | None:
    return _ROOT[0] / "view-cache" if _ROOT else None


def _path(digest: str) -> Path | None:
    base = root()
    if base is None or not digest.startswith("sha256:") or len(digest) != 71:
        return None
    return base / digest[7:]


def file_of(digest: str) -> Path | None:
    path = _path(digest)
    return path if path is not None and path.is_file() else None


def digest_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return "sha256:" + h.hexdigest()


def victims(rows: list[tuple[str, int]], limit: int, keep=()) -> list[str]:
    """Что отпустить, чтобы остальное уместилось в limit: rows — (отпечаток, размер), сначала самые старые по
    использованию. keep не трогается никогда (файл, который сейчас открывают)."""
    keep = set(keep)
    total = sum(size for _, size in rows)
    out = []
    for digest, size in rows:
        if total <= limit:
            break
        if digest in keep:
            continue
        out.append(digest)
        total -= size
    return out


def trim(conn: psycopg.Connection, limit: int | None = None, keep=()) -> list[str]:
    """Отпустить старые файлы кэша, пока всё не уместится в limit; ответ — отпущенные отпечатки. Только папка кэша:
    копии хранилища и файлы на месте не трогаются."""
    rows = conn.execute("SELECT digest, size FROM view_cache ORDER BY used_at, fetched_at, digest").fetchall()
    gone = victims([(d, s) for d, s in rows], LIMIT if limit is None else limit, keep)
    for digest in gone:
        drop(conn, digest)
    return gone


def drop(conn: psycopg.Connection, digest: str) -> None:
    conn.execute("DELETE FROM view_cache WHERE digest = %s", (digest,))
    path = _path(digest)
    if path is not None:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def open_(conn: psycopg.Connection, remote, digest: str, *, transport=None) -> Path:
    """«Открыть» файл облачного кристалла: из кэша, иначе GET /sync/objects/{digest} во временный файл, сверка
    sha256 и только потом в кэш. Ответ — путь к байтам."""
    from . import sync

    found = file_of(digest)
    if found is not None:
        conn.execute("UPDATE view_cache SET used_at = now() WHERE digest = %s", (digest,))
        if conn.execute("SELECT 1 FROM view_cache WHERE digest = %s", (digest,)).fetchone() is None:
            conn.execute("INSERT INTO view_cache (digest, size) VALUES (%s, %s) ON CONFLICT (digest) DO NOTHING",
                         (digest, found.stat().st_size))
        return found
    base = root()
    if base is None or _path(digest) is None:
        raise ViewError("the view cache is not set up", code="offline")
    transport = transport or sync.transport_for(conn, remote.name)
    base.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=base, prefix=".part-")
    os.close(fd)
    part = Path(tmp)
    try:
        try:
            transport.download(f"/api/v1/sync/objects/{digest}", part, min(LIMIT, sync.UPLOAD_MAX))
        except sync.SyncError as e:
            if e.code in ("not_sent", "not_found"):
                raise ViewError("the author took the file back", code="taken") from None
            if e.code == "too_large":
                raise ViewError("the file is larger than the view cache", code="too_large") from None
            if e.state == "offline":
                raise ViewError(str(e), code="offline") from None
            # access revoked, the crystal closed to this person, any other refusal of the file
            raise ViewError("the cloud crystal does not give this file", code="closed") from None
        except OSError as e:                       # TransportError: no connection
            raise ViewError(str(e) or "no connection", code="offline") from None
        if digest_of(part) != digest:
            raise ViewError("the file from the server does not match its digest", code="other_file")
        size = part.stat().st_size
        final = _path(digest)
        os.replace(part, final)
    finally:
        part.unlink(missing_ok=True)
    conn.execute("INSERT INTO view_cache (digest, size) VALUES (%s, %s) ON CONFLICT (digest) DO UPDATE SET "
                 "size = EXCLUDED.size, fetched_at = now(), used_at = now()", (digest, size))
    trim(conn, keep=(digest,))
    return final
