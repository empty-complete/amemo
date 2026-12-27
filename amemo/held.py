"""Придержанные байты: файл без пути (литература, lit-8; спецификация, раздел 6.3).

Так приходят файлы, перетащенные в окно, выбранные в окне выбора браузера и из поля записи. amemo берёт отпечаток и
текст из тех же байт и сразу ищет файл на диске: с тем же именем и размером, потом с тем же размером и отпечатком — в
папке документов, в папках известных мест и в папках, на которые человек указывал раньше. Нашёл в месте, которое
считается (places.counts), — записывает место и отпускает байты. Нашёл только во временной папке или корзине — место
записано, а байты держатся. Не нашёл — байты держатся в папке состояния (held/<hex отпечатка>), без срока: строка
«Без места». amemo их сам не удаляет.

  configure(state) — папка состояния службы или команды (держит held/ и held-folders.json).
  take(conn, store, file, name, source=…, agent=…) — байты временного файла file → объект и версия, место или
    придержанные байты; временный файл забирается (переносится или удаляется). cut в ответе — искали не везде: папка
    больше SEARCH_MAX записей или папок больше FOLDERS_MAX.
  file_of(digest) — придержанные байты этого отпечатка или None (objects.locate смотрит и их).
  bind_folder(conn, store, folder, agent=…) — «Указать папку»: каждый придержанный файл, найденный там, получает место
    и отпускается; папка запоминается.
  save(conn, store, digests=None) — «Сохранить»: придержанные байты → «Загрузки» папки документов, обычный файл с
    местом, без копии в хранилище.
  drop(conn, digests) — «Удалить»: стереть придержанные байты; файл, который цитируют записи, — HeldError records.
  release(conn, digest) — отпустить придержанные байты: у файла есть место (на диске или, после «С файлами», в Zotero).
  waiting(conn) — (число файлов, байт): «Ждут места: 3 файла, 40 МБ»."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import unicodedata
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from . import objects, places
from .ocfl_store import ObjectStore

_ROOT: list[Path] = []
SEARCH_MAX = 20_000           # записей папки на один поиск: поиск не обходит весь диск
FOLDERS_MAX = 200             # папок одного поиска; столько же папок помнит «Указать папку»


class HeldError(ValueError):
    def __init__(self, message: str, code: str, count: int | None = None):
        super().__init__(message)
        self.code = code
        self.count = count


def configure(state: Path | None) -> None:
    _ROOT[:] = [Path(state)] if state is not None else []


def root() -> Path | None:
    return _ROOT[0] / "held" if _ROOT else None


def _name(digest: str) -> str:
    return digest.replace(":", "-")


def file_of(digest: str) -> Path | None:
    base = root()
    if base is None:
        return None
    file = base / _name(digest)
    return file if file.is_file() else None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def _remembered() -> list[str]:
    if not _ROOT:
        return []
    try:
        got = json.loads((_ROOT[0] / "held-folders.json").read_text(encoding="utf-8"))
        return [p for p in got if isinstance(p, str)] if isinstance(got, list) else []
    except (OSError, ValueError):
        return []


def _remember(folder: Path) -> None:
    if not _ROOT:
        return
    kept = [str(folder)] + [p for p in _remembered() if p != str(folder)]
    target = _ROOT[0] / "held-folders.json"
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_suffix(".part")
        part.write_text(json.dumps(kept[:FOLDERS_MAX], ensure_ascii=False), encoding="utf-8")
        os.replace(part, target)
    except OSError:
        pass


def _inside(folder: Path, known: dict[str, Path]) -> bool:
    """Папка лежит в одной из known, и обход той читает и её: скрытую папку по дороге _files пропускает."""
    for name, outer in zip(reversed(folder.parts), folder.parents):
        if name.startswith("."):
            return False
        if os.path.normcase(str(outer)) in known:
            return True
    return False


def _folders(conn, docs: Path | None, *, cut: list | None = None) -> list[Path]:
    """Где искать: папка документов, запомненные папки, папки известных мест (сначала последние) — без повторов и не
    больше FOLDERS_MAX. Папок больше — сначала те, что не лежат внутри другой. Осталась папка, которую обход взятых
    не прочтёт, — отметка в cut (True)."""
    out = ([Path(docs)] if docs is not None else []) + [Path(p) for p in _remembered()]
    if conn.execute("SELECT to_regclass('object_place')").fetchone()[0] is not None:
        for host, value in conn.execute(
                "SELECT host, regexp_replace(value, '[^/]*$', '') FROM object_place WHERE kind = 'path' "
                "AND gone_at IS NULL GROUP BY 1, 2 ORDER BY max(added_at) DESC").fetchall():
            path = places.path_of(host, value)
            if path is not None:
                out.append(Path(path))
    unique: dict[str, Path] = {}
    for folder in out:
        unique.setdefault(os.path.normcase(str(folder)), folder)
    order = list(unique)
    if len(order) > FOLDERS_MAX:
        # the walk of an outer folder reads the folders inside it: these get only the slots that are left
        order.sort(key=lambda key: _inside(unique[key], unique))
    # gone folders count too: on a share that does not answer each is_dir waits, so their number is limited
    taken = {key: unique[key] for key in order[:FOLDERS_MAX]}
    if cut is not None and not all(_inside(unique[key], taken) for key in order[FOLDERS_MAX:]):
        cut.append(True)
    return [folder for folder in taken.values() if folder.is_dir()]


def _sha(file: Path) -> str | None:
    try:
        with open(file, "rb") as f:
            return "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
    except OSError:
        return None


def _files(folders: list[Path], sizes, *, limit: int, cut: list) -> Iterator[tuple[Path, int]]:
    """(файл, размер) — файлы папок с размером из sizes. limit — записей одной папки: дальше её подпапки не читаются, и
    это отмечается в cut (True)."""
    walked: set[str] = set()
    for folder in folders:
        seen = 0
        for here, dirs, files in os.walk(folder):
            dirs[:] = [d for d in dirs if not d.startswith(".")]
            key = os.path.normcase(here)
            if key in walked:                    # a folder inside one of the former
                continue
            if seen > limit:
                cut.append(True)
                break
            walked.add(key)
            for entry in files:
                seen += 1
                file = Path(here) / entry
                try:
                    st = file.stat()
                except OSError:
                    continue
                # a file that is only online is not read: the search would make the cloud drive download it
                if st.st_size in sizes and not file.is_symlink() and not places.online_only(file, st):
                    yield file, st.st_size


def _search_all(folders: list[Path], wanted: list[tuple[str, str, int]], *, limit: int,
                cut: list | None = None) -> dict[str, Path]:
    """{отпечаток: файл} для wanted (отпечаток, имя, размер), все за один обход папок: сначала то же имя и размер,
    потом тот же размер и отпечаток. limit — записей одной папки; кто-то не нашёлся, а папка пройдена не до конца, —
    отметка в cut (True)."""
    named: dict[tuple[str, int], set[str]] = {}
    sized: dict[int, set[str]] = {}
    for digest, name, size in wanted:
        named.setdefault((_nfc(name), size), set()).add(digest)
        sized.setdefault(size, set()).add(digest)
    every = {digest for digest, _, _ in wanted}
    found: dict[str, Path] = {}
    hashed: dict[Path, str | None] = {}
    others: list[tuple[Path, int]] = []
    stopped: list = []
    for file, size in _files(folders, sized, limit=limit, cut=stopped) if wanted else ():
        same = named.get((_nfc(file.name), size))
        if same:
            sha = hashed[file] = _sha(file)
            if sha is not None and sha in same:
                found.setdefault(sha, file)
                if len(found) == len(every):
                    return found
        others.append((file, size))
    for file, size in others:
        if all(digest in found for digest in sized[size]):
            continue
        sha = hashed[file] if file in hashed else _sha(file)
        if sha is not None and sha in sized[size]:
            found.setdefault(sha, file)
    if stopped and cut is not None and len(found) < len(every):
        cut.append(True)
    return found


def _search(folders: list[Path], name: str, size: int, digest: str, *, limit: int | None = None,
            cut: list | None = None) -> Path | None:
    """Файл с теми же байтами (_search_all); предел папки без limit — SEARCH_MAX."""
    return _search_all(folders, [(digest, name, size)], limit=SEARCH_MAX if limit is None else limit,
                       cut=cut).get(digest)


def take(conn: psycopg.Connection, store: ObjectStore, file: Path, name: str, *, source: str,
         agent: str) -> dict:
    """Байты без пути → объект и версия (описание модуля). Ответ: id, version, name, created, state (in_place или
    no_place) и у no_place — cut, если искали не везде. Из поля записи (capture) читаются страницы карточки:
    «Запомнить» ждёт этого ответа, остальные страницы прочтёт сверка цитаты."""
    only = objects.COVER_PAGES if source == "capture" else None
    name = _nfc(Path(name.replace("\\", "/")).name) or "file"
    size = file.stat().st_size
    with open(file, "rb") as f:
        digest = "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
    cut: list = []
    found = _search(_folders(conn, store.docs, cut=cut), name, size, digest, cut=cut)
    if found is not None and places.counts(found):
        got = objects.add_file(conn, store, found, agent=agent, only=only)
        file.unlink(missing_ok=True)
        return {"id": str(got.version.object_id), "version": got.version.n, "name": name,
                "created": got.version.created, "state": "in_place"}
    got = objects.add_held(conn, file, name, agent=agent, place=found, only=only)
    base = root()
    if base is None:
        raise HeldError("no state folder for the held bytes", "unavailable")
    base.mkdir(parents=True, exist_ok=True, mode=0o700)
    target = base / _name(digest)
    if target.is_file() and _sha(target) == digest:
        file.unlink(missing_ok=True)
    else:
        shutil.move(str(file), target)
    with conn.transaction():
        conn.execute("INSERT INTO object_held (digest, name, size, source, held_at) VALUES (%s, %s, %s, %s, %s) "
                     "ON CONFLICT (digest) DO NOTHING", (digest, name, size, source, _now()))
    return {"id": str(got.version.object_id), "version": got.version.n, "name": name,
            "created": got.version.created, "state": "no_place",
            **({"cut": True} if cut and found is None else {})}


def release(conn, digest: str) -> None:
    with conn.transaction():
        conn.execute("DELETE FROM object_held WHERE digest = %s", (digest,))
    held = file_of(digest)
    if held is not None:
        held.unlink(missing_ok=True)


def settle(conn: psycopg.Connection, file: Path, digest: str, name: str) -> None:
    """A file added by its path (6.3, point 2): in a place that counts, held bytes of the same digest are let go;
    in a temporary folder or the trash the bytes are held all the same (a copy in held/, checked by digest), so the
    file outlives the cleaning of that folder."""
    if places.counts(file):
        if conn.execute("SELECT 1 FROM object_held WHERE digest = %s", (digest,)).fetchone():
            release(conn, digest)
        return
    base = root()
    if base is None:
        return
    target = base / _name(digest)
    try:
        base.mkdir(parents=True, exist_ok=True, mode=0o700)
        if not (target.is_file() and _sha(target) == digest):
            part = base / (target.name + ".part")
            shutil.copyfile(file, part)
            if _sha(part) != digest:             # the file changed while it was copied: nothing is held
                part.unlink(missing_ok=True)
                return
            os.replace(part, target)
    except OSError:
        return                                   # the file stays added with its place, as before
    with conn.transaction():
        conn.execute("INSERT INTO object_held (digest, name, size, source, held_at) VALUES (%s, %s, %s, 'picker', %s) "
                     "ON CONFLICT (digest) DO NOTHING", (digest, _nfc(name), target.stat().st_size, _now()))


def _held(conn, digests: list[str] | None = None) -> list[tuple[str, str, int]]:
    if digests is None:
        return conn.execute("SELECT digest, name, size FROM object_held ORDER BY held_at").fetchall()
    return conn.execute("SELECT digest, name, size FROM object_held WHERE digest = ANY(%s) ORDER BY held_at",
                        (list(digests),)).fetchall()


def bind_folder(conn: psycopg.Connection, store: ObjectStore, folder: Path, *, agent: str,
                cut: list | None = None) -> int:
    """«Указать папку»: придержанные файлы, найденные в folder (имя, размер, отпечаток), получают место и
    отпускаются. Вернуть число привязанных. Папку назвал человек: предел — как у «Папка» (doc_jobs.FOLDER_MAX);
    поиск, остановленный на нём, отмечается в cut."""
    from .doc_jobs import FOLDER_MAX
    _remember(folder)
    bound = 0
    files = _held(conn)
    there = _search_all([folder], files, limit=FOLDER_MAX, cut=cut)
    for digest, _, _ in files:
        found = there.get(digest)
        if found is None:
            continue
        objects.add_file(conn, store, found, agent=agent)
        if places.counts(found):
            release(conn, digest)
            bound += 1
    return bound


def save(conn: psycopg.Connection, store: ObjectStore, digests: list[str] | None = None) -> int:
    """«Сохранить»: придержанные байты → «Загрузки» папки документов (objects.to_uploads); копии в хранилище нет."""
    saved = 0
    for digest, name, _ in _held(conn, digests):
        held = file_of(digest)
        row = conn.execute("SELECT object_id FROM object_version WHERE digest = %s ORDER BY "
                           f"{objects.personal_first(conn)} LIMIT 1", (digest,)).fetchone()
        if held is None or row is None:
            continue
        with conn.transaction():
            at = objects._lock(conn)
            key = objects.to_uploads(conn, store.docs, row[0], held, name, digest, at)
        if key is None:
            raise HeldError("the documents folder is not available", "docs_unavailable")
        release(conn, digest)
        saved += 1
    return saved


def drop(conn: psycopg.Connection, digests: list[str]) -> int:
    """«Удалить»: стереть придержанные байты. Файл, который цитируют записи, не удаляется: HeldError records с числом
    записей. Строки, которые не «Без места», не трогаются."""
    rows = _held(conn, digests)
    for digest, _, _ in rows:
        # the card of the file holds it as a source without a quote (lit-15): it is not a record that cites the file
        cited = conn.execute(
            "SELECT count(DISTINCT r.atom_id) FROM atom_current r JOIN atom a ON a.id = r.atom_id "
            "JOIN object_version v ON v.digest = %s WHERE "
            "EXISTS (SELECT 1 FROM source s WHERE s.atom_revision_id = r.id AND s.object_id = v.object_id AND "
            "  NOT (s.quote IS NULL AND a.kind IN ('document', 'edition'))) OR "
            "r.payload->'attachments' @> jsonb_build_array(jsonb_build_object('object', 'obj:' || v.object_id::text))",
            (digest,)).fetchone()[0]
        if cited:
            raise HeldError(f"{cited} records cite the file", "records", cited)
    for digest, _, _ in rows:
        release(conn, digest)
    return len(rows)


def waiting(conn: psycopg.Connection) -> tuple[int, int]:
    if conn.execute("SELECT to_regclass('object_held')").fetchone()[0] is None:
        return 0, 0
    count, size = conn.execute("SELECT count(*), coalesce(sum(size), 0) FROM object_held").fetchone()
    return int(count), int(size)
