"""Объекты источников в базе: файлы (копии в хранилище OCFL), страницы сайтов, переписка; их текст и статус.

  ingest(conn, store, docs, path, agent=…) — файл из папки документов → объект и версия:
    - такое содержимое (digest) уже есть — та же версия; путь запоминается за её объектом, если он ещё ничей;
    - путь известен, содержимое новое — следующая версия объекта этого пути; ревизии со ссылкой на прежние
      версии получают пункт source_changed (review.on_new_version) в той же транзакции;
    - иначе — новый объект. Личная база файл не копирует, и запись прямо в облачный кристалл (_team_file) тоже:
      место файла записывается (places.note, object_place), байты версии находит locate (копия, место, потом папка
      документов). Копирует сервер команды.
  add_file(conn, store, file, agent=…) — «Добавить» (lit-6): файл из любой папки, путь которого прошёл
    places.allowed → объект и версия без копии и без пути в object_path; место записывается (places.note,
    added_by — человек). Отпечаток и текст — из одного чтения (раздел 6.1): размер и время до и после; файл
    менялся, пока читался, — текст выброшен, AddedFile.changing. Те же байты по второму пути — новое место у той же
    версии, не новая версия и не новый объект (П6.1).
  store_file(conn, store, file, name, agent=…) — файл не из папки документов (вложение перенесённой заметки) →
    объект и версия по тем же правилам содержимого, но без пути в object_path.
  web(conn, url) / message(conn, title) — объект без файла: одна версия без digest.
  upload(conn, store, docs, part, path, agent=…) — загруженный файл: в папку документов по пути (не затирая
    другой файл: ObjectError path_taken) и ingest; docs_root — папка документов или ObjectError docs_unavailable.
  adopt(conn, store, record, files=…, agent=…) — объект из подборки с тем же id, его версии и файлы, какие пришли.
  resolve_sources(conn, store, docs, payload, agent=…) — path источников тела → object, object_version, digest.
  locate(conn, store, object_id, n) — файл версии: копия в хранилище, потом записанное место этого отпечатка (размер и
    время те же — без чтения), потом файл папки документов с тем же размером и отпечатком; file_state — copy, in_place или not_found; had_copies, init_store, earlier_copies — о копиях.
  text(conn, store, object_id, n) — текст версии по страницам, в NFC; object_text по digest — не кэш: его строки
    меняет и удаляет только сессия с настройкой amemo.text_forget (0070, триггер amemo_text_guard).
  extraction(conn, store, object_id, n) — то же с отметками OCR (sources.Extracted): какие страницы распознаны,
    какие — сканы без текстового слоя, которые нечем было распознать (text_source image); такой кэш не вечен —
    когда OCR появляется, текст извлекается заново.
  mark(conn, object_id, status, agent=…) — отметка, что из объекта атомизировано (читает lookup.object_status).
  sheet(conn, store, object_id, n, name, cell_range) — окно листа xlsx: ячейки как в тексте для сверки,
    до SHEET_MAX_CELLS за вызов, без диапазона — A1:L40; ObjectError.code: not_found, invalid, too_large
    (not_found — и там, где нет объекта или версии: text, mark).
id объекта в этих функциях и в lookup — UUID или ссылка obj:<UUID>, как её отдаёт lookup.object_by_path.

Путь в папке документов — от её корня, как его прислали: «\\» читается как «/», имена сравниваются в NFC (имена
файлов из архивов и macOS бывают в NFD); абсолютный путь и «..» — ошибка. Ключ пути — этот путь в NFC, а не путь,
куда ведёт ссылка; имя объекта — имя самого файла. Путь к файлу без расширения,
к папке или в существующую папку — ошибка с подсказкой, а не переписка: иначе источник остался бы без копии
и без сверки цитаты.

Объекты пишутся отдельной транзакцией, до пакета изменений: копия файла — содержимое, а не утверждение, она
остаётся, даже если пакет потом отклонят. Записи объектов идут по очереди под одной рекомендательной блокировкой:
номер версии и копию в хранилище два процесса не делят. Порядок — строки базы, копия, фиксация: сбой копии
откатывает строки; сбой фиксации оставляет в хранилище версию, которую повтор примет или откатит
(amemo/ocfl_store.py). Корень хранилища создаётся первой копией (init_store); если у базы были копии (had_copies:
версия, которой locate не находит), а корня нет, — ошибка: папка данных не подключена.
"""
from __future__ import annotations

import contextvars
import errno
import hashlib
import mimetypes
import os
import posixpath
import re
import shutil
import threading
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path, PurePosixPath

import psycopg

from . import extract, model_v1, places, review, sources
from .ids import uuid7
from .ocfl_store import ObjectStore, StoreError
from .records import as_uuid

# Запись в подключённый командный кристалл (sync.local_writes): id подключения. Пока задан, файл, страница и переписка
# источников становятся объектами копии этого кристалла (sync_object): существующий объект копии с тем же
# содержимым — он, иначе новый объект — даже если личный объект с тем же содержимым есть. Так командная запись никогда
# не ссылается на личный объект, и push не уносит на сервер ни его имя, ни другие его версии (план синхронизации, C2).
TEAM_OBJECTS: contextvars.ContextVar = contextvars.ContextVar("amemo_team_objects", default=None)


def _team_object(conn, remote, kind: str, *, digest=None, column=None, value=None) -> tuple | None:
    """Объект копии командного кристалла с этим содержимым (файл — digest, страница — адрес, переписка — название)."""
    if digest is not None:
        return conn.execute("SELECT v.object_id, v.n FROM object_version v JOIN sync_object so ON so.object_id = "
                            "v.object_id AND so.remote = %s WHERE v.digest = %s ORDER BY v.object_id LIMIT 1",
                            (remote, digest)).fetchone()
    return conn.execute(f"SELECT o.id, 1 FROM object o JOIN sync_object so ON so.object_id = o.id AND so.remote = %s "
                        f"WHERE o.kind = %s AND o.{column} = %s ORDER BY o.id LIMIT 1", (remote, kind, value)).fetchone()


def personal_first(conn, column: str = "object_id") -> str:
    """Порядок поиска своего объекта по содержимому: личные объекты раньше объектов копий командных кристаллов
    (sync_object), при равенстве — наименьший id. Личный файл не привязывается к объекту копии, если есть личный."""
    if conn.execute("SELECT to_regclass('sync_object')").fetchone()[0] is None:          # база до 0036
        return f"{column}"
    return f"({column} IN (SELECT object_id FROM sync_object)) IS TRUE, {column}"


def _own(conn, remote, object_id) -> None:
    conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'local') "
                 "ON CONFLICT (object_id, remote) DO NOTHING", (object_id, remote))

OBJECTS_LOCK = 0x616D656D00000002          # ключ pg_advisory_xact_lock записи объектов: «amemo» + 2
# адрес сайта: схема, www. или первый сегмент — домен латиницей («example.org/docs/TS.pdf»)
URL = re.compile(r"^(?:[a-z][a-z0-9+.-]*://|www\.)|^[a-z0-9-]+(?:\.[a-z0-9-]+)+/", re.I)
DOMAIN = re.compile(r"[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}", re.I)     # «example.org» без схемы и пути
AGENT = re.compile(r"^(person|model):[a-z0-9_.-]+$")         # как CHECK таблицы agent
GUESS_SUFFIXES = (".pdf", ".md", ".txt")       # расширения, которые проверяются у пути без расширения
STATUSES = {s.value for s in model_v1.ObjectStatus}


class ObjectError(ValueError):
    """Ошибка данных объекта; code (если есть) — машинный признак для службы: not_found, invalid, too_large,
    path_taken (по пути загрузки другой файл), docs_unavailable (нет папки документов)."""

    def __init__(self, *args, code: str | None = None):
        super().__init__(*args)
        self.code = code


@dataclass
class Version:
    object_id: uuid.UUID
    n: int
    digest: str | None
    kind: str
    created: bool          # False — такая версия уже была

    @property
    def ref(self) -> str:
        return f"obj:{self.object_id}"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def object_uuid(value: uuid.UUID | str) -> uuid.UUID:
    """id объекта из вызова: UUID или ссылка obj:<UUID>; иначе RecordError."""
    if isinstance(value, str) and value.startswith("obj:"):
        value = value[4:]
    return as_uuid(value, "object_id")


def _clean(path: str) -> str:
    return path.strip().replace("\\", "/")


def path_key(path: str) -> str:
    """Путь файла папки документов, каким его держит object_path."""
    return _nfc(posixpath.normpath(_clean(path)))


def _is(check, path: Path | None) -> bool:
    """is_file / is_dir без исключения: слишком длинное имя или нет прав — «нет такого»."""
    try:
        return path is not None and check(path)
    except OSError:
        return False


def _locate(docs: Path, path: str, check=Path.is_file) -> Path | None:
    """Файл (или папка, check=Path.is_dir) по пути внутри папки документов или None. Не нашёлся как есть — ищется
    по частям пути с именами в NFC."""
    file = sources.safe_join(docs, path)
    if _is(check, file):
        return file
    current = docs
    for part in PurePosixPath(path).parts:
        if part == "..":
            return None
        try:
            current = next((c for c in current.iterdir() if _nfc(c.name) == _nfc(part)), None)
        except OSError:
            return None
        if current is None:
            return None
    file = sources.safe_join(docs, current.relative_to(docs).as_posix())
    return file if _is(check, file) else None


def _check_relative(path: str) -> None:
    """Путь — от корня папки документов и вниз: ключ пути неизменен, выход выше корня дал бы чужой ключ."""
    if PurePosixPath(path).is_absolute():
        raise ObjectError(f"{path}: a path from the root of the documents folder is required, not an absolute one")
    if ".." in PurePosixPath(path).parts:
        raise ObjectError(f"{path}: «..» is not allowed in a path — a path down from the root of the documents folder is required")


def _check_agent(agent: str) -> None:
    """Агент пишется в базу (ingest записывает его до блокировки объектов): неверный — ObjectError, а не сбой
    ограничения таблицы agent."""
    if not isinstance(agent, str) or not AGENT.fullmatch(agent):
        raise ObjectError(f"agent {agent!r}: person:<name> or model:<name> is required (lowercase Latin letters, digits, "
                          "«_», «.», «-»)")


def _require_autocommit(conn: psycopg.Connection) -> None:
    if not conn.autocommit:
        raise ObjectError("a connection with autocommit=True is required (db.connect): otherwise the write is not committed")


def _lock(conn: psycopg.Connection) -> datetime:
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (OBJECTS_LOCK,))
    return _now()


def _add_path(conn, path: str, object_id: uuid.UUID, at: datetime) -> None:
    conn.execute("INSERT INTO object_path (path, object_id, added_at) VALUES (%s, %s, %s) "
                 "ON CONFLICT (path) DO NOTHING", (path, object_id, at))


# --- где лежит файл версии (литература, lit-1: файл не копируется) ---
#
# Личная база больше не копирует файл из папки документов: версия помнит digest и размер, путь — object_path.
# locate находит байты версии: копия в хранилище (прежние копии и копии обмена), потом записанные места этого
# отпечатка (object_place, lit-3: размер и время те же — файл не перечитывается), потом файл в папке документов с тем
# же размером и отпечатком — по путям любого объекта, у которого есть версия с этим digest. На сервере команды байты
# всегда копия: там locate смотрит только копии.

_DIGESTS: dict[str, tuple[int, int, int, str]] = {}   # память процесса: путь → (размер, mtime_ns, inode, digest)
_DIGESTS_MAX = 4096
_DIGESTS_LOCK = threading.Lock()


class NotHere(StoreError):
    """У версии нет копии, и в папке документов нет файла с её содержимым."""


def _online_only(name: str) -> ObjectError:
    """The refusal to read a file of a cloud drive that is only online («Не скачан»)."""
    return ObjectError(f"{name}: the cloud drive keeps the file only online — download it first",
                       code="not_downloaded")


def _remember(file: Path, st: os.stat_result, digest: str) -> None:
    with _DIGESTS_LOCK:
        if len(_DIGESTS) >= _DIGESTS_MAX:
            _DIGESTS.pop(next(iter(_DIGESTS)))
        _DIGESTS[str(file)] = (st.st_size, st.st_mtime_ns, st.st_ino, digest)


def _file_digest(file: Path, size: int | None) -> str | None:
    """digest файла, если его размер равен size (None — размер неизвестен); не читается — None. Хэш считается,
    только когда размер подошёл, и только когда путь, размер и mtime_ns не дают digest, прочитанный в последний раз."""
    try:
        st = file.stat()
    except OSError:
        return None
    if size is not None and st.st_size != size:
        return None
    got = _DIGESTS.get(str(file))
    if got is not None and got[:3] == (st.st_size, st.st_mtime_ns, st.st_ino):
        return got[3]
    try:
        with open(file, "rb") as f:
            digest = "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
            after = os.fstat(f.fileno())
    except OSError:
        return None
    if (after.st_size, after.st_mtime_ns) == (st.st_size, st.st_mtime_ns):   # файл менялся, пока читался, — не помнить
        _remember(file, st, digest)
    return digest


def _copy_file(store: ObjectStore, object_id, n: int, digest: str | None = None) -> Path | None:
    """Копия версии в хранилище: обычный файл внутри папки объекта (инвентарь не уводит наружу), или None. digest —
    копия считается, только когда digest версии в инвентаре тот же (версия, оставшаяся в хранилище после сбоя или
    восстановления одной базы, — чужая редакция)."""
    if digest is not None and store.version_digest(object_id, n) != digest:
        # one store object per digest (lit-10a, «Хранить копию»): the bytes of every version with this digest
        return store.digest_content(digest)
    try:
        path = store.content(object_id, n)
        resolved = path.resolve()
        if resolved.is_relative_to(store.object_dir(object_id).resolve()) and resolved.is_file():
            return resolved
    except (StoreError, OSError, ValueError, KeyError, TypeError):
        pass
    return None


def _in_docs(conn, docs: Path | None, digest: str, size: int | None, among: list | None = None) -> Path | None:
    """Файл папки документов с этим содержимым: пути объектов, у которых есть версия с этим digest (among — только
    этих объектов), сначала последние; размер, потом отпечаток."""
    if docs is None:
        return None
    try:
        root = Path(docs).resolve()
    except OSError:
        return None
    if not _is(Path.is_dir, root):
        return None
    where, args = ("AND p.object_id = ANY(%s)", (digest, list(among))) if among is not None else ("", (digest,))
    rows = conn.execute("SELECT p.path FROM object_path p WHERE p.object_id IN (SELECT object_id FROM object_version "
                        f"WHERE digest = %s) {where} ORDER BY p.added_at DESC, p.path", args).fetchall()
    for (rel,) in rows:
        file = _locate(root, rel)
        if file is not None and not places.online_only(file) and _file_digest(file, size) == digest:
            return file
    return None


def _find(conn, store: ObjectStore, object_id: uuid.UUID, n: int, *, among: list | None = None,
          ask_zotero: bool = False, online: bool = False) -> tuple[Path | None, str | None]:
    """(байты версии, откуда: copy или in_place) или (None, None); версии без файла — ObjectError. Место Zotero
    (lit-35): ask_zotero — спросить Zotero, где файл (только locate: дело человека); иначе только последний виденный
    путь, без запроса — обходы всех версий (had_copies, not_here, file_state) Zotero не зовут.
    not_downloaded — файл на месте, но облачный диск держит его только в сети («Не скачан»): путь известен (или None,
    когда размер или время другие), а чтение начало бы скачивание — читать можно по нажатию человека (online)."""
    row = conn.execute("SELECT digest, size FROM object_version WHERE object_id = %s AND n = %s",
                       (object_id, n)).fetchone()
    if row is None:
        raise ObjectError(f"obj:{object_id}: no version {n}", code="not_found")
    digest, size = row
    if digest is None:
        raise ObjectError(f"obj:{object_id}: version {n} has no file (a web page or a message)", code="invalid")
    found = _copy_file(store, object_id, n, digest)
    if found is not None:
        return found, "copy"
    limit, args = ("AND object_id = ANY(%s)", (digest, object_id, n, list(among))) if among is not None \
        else ("", (digest, object_id, n))
    for other, m in conn.execute(f"SELECT object_id, n FROM object_version WHERE digest = %s AND NOT (object_id = %s "
                                 f"AND n = %s) {limit} ORDER BY {personal_first(conn)}, n LIMIT 8", args).fetchall():
        found = _copy_file(store, other, m, digest)
        if found is not None:
            return found, "copy"
    server = _team_server(conn)
    waiting: tuple[Path | None, str | None] = (None, None)
    if not server or _before_team(conn, object_id, n):
        kin = None if among is None else [object_id, *among]
        if not server:
            # записанные места этого отпечатка (lit-3): размер и время те же — без чтения файла
            for place in places.live(conn, digest, among=kin):
                found = places.reach(place, digest_of=_file_digest, online=online)
                if places.not_downloaded(place):
                    waiting = waiting if waiting[0] is not None else (found, "not_downloaded")
                elif found is not None:
                    return found, "in_place"
            from .zotero import files as zotero_files
            away: list = []
            found = zotero_files.reach(conn, digest, among=kin, ask=ask_zotero, forbidden=(store.root,),
                                       online=online, away=away)
            if found is not None:
                return found, "in_place"
            if away and waiting[1] is None:
                waiting = (None, "not_downloaded")
        # сервер команды читает папку документов только для версий, записанных до режима команды, и только по
        # известному пути (object_path), никогда по пути из запроса (рецензия lost-3)
        found = _in_docs(conn, store.docs, digest, size, kin)
        if found is not None:
            return found, "in_place"
        if not server:
            # придержанные байты файла без пути (lit-8): строка «Без места»
            from . import held
            found = held.file_of(digest)
            if found is not None:
                return found, "no_place"
    if not server:
        # bytes fetched by «Открыть» from a cloud crystal (lit-31): a cache, not a copy; «Хранить копию» reads them
        from . import view_cache
        found = view_cache.file_of(digest)
        if found is not None:
            return found, "viewed"
    return waiting


def edition_file(conn: psycopg.Connection, docs: Path | None, object_id: uuid.UUID, n: int, *,
                 forbidden: tuple = ()) -> Path | None:
    """Файл с содержимым версии n: записанное место этого объекта (lit-6: файл, добавленный из любой папки), потом
    файл папки документов по путям этого объекта (размер, потом отпечаток), или None. Никогда хранилище: «Показать в
    папке» не показывает копию. Файл из Zotero (lit-35) — по его месту Zotero, как у «Открыть»; forbidden —
    папки amemo (хранилище), которых этот путь не покажет."""
    from . import same_text

    row = conn.execute("SELECT digest, size FROM object_version WHERE object_id = %s AND n = %s",
                       (object_id, n)).fetchone()
    if row is None or row[0] is None:
        return None
    found = _edition_file(conn, docs, object_id, row, forbidden)
    for m in same_text.kin(conn, object_id, n) if found is None else ():
        # a version with the same text (6.6: a highlight saved in the PDF) shows the source of version n
        found = _edition_file(conn, docs, object_id, conn.execute(
            "SELECT digest, size FROM object_version WHERE object_id = %s AND n = %s", (object_id, m)).fetchone(),
            forbidden)
        if found is not None:
            break
    return found


def _edition_file(conn, docs: Path | None, object_id: uuid.UUID, row, forbidden: tuple) -> Path | None:
    if not _team_server(conn):
        for place in places.live(conn, row[0], among=[object_id]):
            found = places.reach(place, digest_of=_file_digest)
            if found is not None:
                return found
        from .zotero import files as zotero_files
        found = zotero_files.reach(conn, row[0], among=[object_id], ask=True, forbidden=forbidden)
        if found is not None:
            return found
    return _in_docs(conn, docs, row[0], row[1], [object_id])


def locate(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID | str, n: int, *,
           among: list | None = None, online: bool = False, cut: list | None = None) -> Path:
    """Файл версии n: копия в хранилище, потом файл папки документов с тем же размером и отпечатком (правила — выше).
    among — объекты, у которых можно взять те же байты (None — любые с этим digest); сама версия — всегда. Нет
    версии — ObjectError not_found, версия без файла — ObjectError invalid, байтов нигде нет — NotHere; файл облачного
    диска есть только в сети — тоже NotHere, кроме online (человек нажал «Открыть»: диск скачает файл). cut — отметка,
    что переехавший файл искали не везде (moved.relocate)."""
    object_id = object_uuid(object_id)
    found, how = _find(conn, store, object_id, n, among=among, ask_zotero=True, online=online)
    if how == "not_downloaded" and not online:
        raise NotHere(f"obj:{object_id}: version {n} is not downloaded: the cloud drive keeps the file only online")
    if (found is None and among is None and conn.info.transaction_status == psycopg.pq.TransactionStatus.IDLE
            and not _team_server(conn)):
        # the place does not answer: the same name and size, then the same digest, in the same folder, the documents
        # folder and the folders of other known files (lit-9, 6.5); only outside a transaction: it writes the place
        from . import moved
        try:
            found = moved.relocate(conn, store, object_id, n, cut=cut)
        except (moved.MovedError, OSError):
            found = None
    if found is None:
        raise NotHere(f"obj:{object_id}: no copy of version {n} and no file with its content in the documents folder")
    return found


def file_state(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID | str, n: int) -> str | None:
    """Состояние файла версии: copy, in_place, not_downloaded, not_found; у версии без файла — None."""
    try:
        _, how = _find(conn, store, object_uuid(object_id), n)
    except ObjectError:
        return None
    if how == "viewed":                      # only in the view cache of a cloud crystal (lit-31): not a copy
        return "in_cloud"
    return how or "not_found"


def had_copies(conn: psycopg.Connection, store: ObjectStore, *, pulled: bool = True) -> bool:
    """Есть версия файла, у которой есть или была копия: до таблицы object_copy (lit-10a) — версия, которой locate
    не находит. Там, где сегодня «в базе есть файлы» значит «хранилище обязано быть»: пустая папка хранилища при
    потерянных копиях — неподключённый том. pulled=False — без файлов, которые пришли из облачного кристалла и ещё
    не скачаны (fetch_files)."""
    # a base born keeping files in place (db.prepare) that never made a store root has no copy to lose: a file that
    # was edited or deleted in place is not a lost copy (PR 277 round: one deleted file blocked every later copy)
    marks = dict(conn.execute("SELECT key, value FROM meta WHERE key IN ('files_in_place', 'store_made')").fetchall())
    if "files_in_place" in marks and "store_made" not in marks:
        return False
    from . import copies
    if copies.lost(conn, store):          # a copy written down in object_copy (lit-10a) that the store does not hold
        return True
    skip = "" if pulled else ("AND NOT EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = v.object_id "
                              "AND so.origin = 'pulled')")
    # версия из Zotero (lit-35) копии не имела никогда: её файл в хранилище Zotero, а не потерянная копия
    if conn.execute("SELECT to_regclass('object_place')").fetchone()[0] is not None:
        skip += (" AND NOT EXISTS (SELECT 1 FROM object_place zp WHERE zp.object_id = v.object_id AND zp.n = v.n "
                 "AND zp.kind = 'zotero' AND zp.gone_at IS NULL)")
    for object_id, n in conn.execute(f"SELECT v.object_id, v.n FROM object_version v WHERE v.digest IS NOT NULL {skip} "
                                     "ORDER BY v.object_id, v.n").fetchall():
        found, _ = _find(conn, store, object_id, n)
        if found is None:
            return True
    return False


def volume_away(conn: psycopg.Connection, store: ObjectStore) -> bool:
    """Корня хранилища нет, а у базы есть версия, которой locate не находит: это неподключённый том, а не ушедший
    файл (как у бэкапа и ответа 503); экспорт тогда отказывает, а не идёт молча без файлов."""
    return not (store.root / "0=ocfl_1.1").is_file() and had_copies(conn, store)


def not_here(conn: psycopg.Connection, store: ObjectStore) -> int:
    """Сколько версий файлов locate не находит ни копией, ни на месте (для сообщений init и doctor)."""
    count = 0
    for object_id, n in conn.execute("SELECT object_id, n FROM object_version WHERE digest IS NOT NULL "
                                     "ORDER BY object_id, n").fetchall():
        found, _ = _find(conn, store, object_id, n)
        count += found is None
    return count


def init_store(conn: psycopg.Connection, store: ObjectStore, *, pulled: bool = True) -> None:
    """Корень хранилища перед копией (под OBJECTS_LOCK): есть — проверить; нет — создать, если копий не было
    (had_copies). Дорогой обход had_copies идёт, только когда корня нет."""
    if (store.root / "0=ocfl_1.1").is_file():
        store.init(create=False)
    else:
        store.init(create=not had_copies(conn, store, pulled=pulled))
    _store_made(conn)


def _store_made(conn) -> None:
    """The base has had a store root: from now on a missing root is a volume that is not connected."""
    conn.execute("INSERT INTO meta (key, value) VALUES ('store_made', 'true'::jsonb) ON CONFLICT (key) DO NOTHING")


def earlier_copies(conn: psycopg.Connection, store: ObjectStore) -> bool:
    """В хранилище этой базы лежит хотя бы одна копия версии файла: по хранилищу и таблицам, без чтения файлов.
    Для уведомления «amemo больше не копирует файлы.»; на сервере команды — False."""
    if _team_server(conn) or not (store.root / "0=ocfl_1.1").is_file():
        return False
    for object_id, n in conn.execute("SELECT object_id, n FROM object_version WHERE digest IS NOT NULL "
                                     "ORDER BY object_id, n"):
        if store.head(object_id) >= n:
            return True
    return False


def free_name(docs: Path, name: str, conn=None, object_id: uuid.UUID | None = None) -> str:
    """Путь в «Загрузках» для файла name, которого там ещё нет: «Загрузки/имя», «Загрузки/имя (2)» … Имя свободно,
    только когда его нет ни на диске, ни в object_path у другого объекта (conn; файл того пути мог уйти, а строка
    осталась — новая версия по нему не нашлась бы)."""
    name = _nfc(PurePosixPath(_clean(name)).name) or "file"
    stem, dot, ext = name.rpartition(".")
    if not dot or not stem:
        stem, ext = name, ""
    for i in range(1, 10_000):
        candidate = name if i == 1 else f"{stem} ({i}){'.' + ext if ext else ''}"
        key = f"{UPLOADS}/{candidate}"
        if _locate(docs, key, Path.exists) is not None:
            continue
        if conn is not None:
            owner = conn.execute("SELECT object_id FROM object_path WHERE path = %s", (key,)).fetchone()
            if owner is not None and owner[0] != object_id:
                continue
        return key
    raise ObjectError(f"{UPLOADS}: no free name for {name}")


def to_uploads(conn, docs: Path | None, object_id: uuid.UUID, src: Path, name: str, digest: str,
               at: datetime) -> str | None:
    """Файл версии, которая не встаёт в хранилище следом за последней копией (хранилище требует версии подряд):
    в «Загрузки» папки документов со своим путём в object_path и местом файла, чтобы ничего не пропало. Нет папки документов
    или запись не удалась — None (вызывающий предупреждает). Тот же файл уже лежит по такому пути — он и берётся."""
    if docs is None or not _is(Path.is_dir, Path(docs)):
        return None
    root = Path(docs).resolve()
    # the same file already kept for this object under «Загрузки»: it is taken, so every caller may repeat
    # (second reading r2-objects-1)
    for (rel,) in conn.execute("SELECT path FROM object_path WHERE object_id = %s AND path LIKE %s "
                               "ORDER BY added_at, path", (object_id, f"{UPLOADS}/%")).fetchall():
        file = _locate(root, rel)
        if file is not None and _file_digest(file, None) == digest:
            return rel
    tmp = None
    try:
        key = free_name(root, name, conn, object_id)
        target = sources.safe_join(root, key)
        if target is None:
            return None
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name(f".{target.name}.{uuid.uuid4().hex[:8]}.part")
        shutil.copyfile(src, tmp)
        if _file_digest(tmp, None) != digest:
            return None
        try:
            os.link(tmp, target)                  # не затирает файл, который успел появиться по этому пути
        except OSError as e:
            if e.errno not in NO_LINKS:
                return None
            if os.path.lexists(target):
                return None
            os.replace(tmp, target)
    except (OSError, ObjectError):
        return None
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)
    _add_path(conn, key, object_id, at)          # имя свободно и в object_path (free_name): строка — этого объекта
    if not _team_server(conn):
        # место файла (lit-3): версия этих байт у объекта уже записана (adopt, fetch_files, keep_bytes)
        row = conn.execute("SELECT n FROM object_version WHERE object_id = %s AND digest = %s ORDER BY n DESC LIMIT 1",
                           (object_id, digest)).fetchone()
        if row is not None:
            places.note(conn, object_id, row[0], target, added_by="import", at=at)
    return key


def _has_copy(conn, store: ObjectStore, object_id: uuid.UUID, n: int, digest: str) -> bool:
    """У версии есть копия в хранилище: своя или другой версии с тем же digest (файл на месте — не копия)."""
    if _copy_file(store, object_id, n, digest) is not None:
        return True
    return any(_copy_file(store, o, m, digest) is not None for o, m in conn.execute(
        "SELECT object_id, n FROM object_version WHERE digest = %s AND NOT (object_id = %s AND n = %s)",
        (digest, object_id, n)).fetchall())


def _store_in_row(conn, store: ObjectStore, object_id: uuid.UUID, n: int, file: Path, name: str, digest: str, *,
                  user: str, message: str, origin: str) -> bool:
    """copies.add_in_row: version n into the store with the missing numbers before it, and its object_copy row."""
    from . import copies
    return copies.add_in_row(conn, store, object_id, n, Path(file), name, digest, user=user, message=message,
                             origin=origin)


def keep_bytes(conn, store: ObjectStore, object_id: uuid.UUID, n: int, file: Path, name: str, digest: str, *,
               agent: str, at: datetime, origin: str = "attachment") -> None:
    """Байты известной версии, у которой нет копии, — в хранилище следом за последней копией, иначе в «Загрузки».
    Не удалось ни то ни другое — ObjectError: вызывающий не сообщает об успехе, а байты не теряются молча."""
    if _has_copy(conn, store, object_id, n, digest):
        return
    if _store_in_row(conn, store, object_id, n, Path(file), name or "file", digest, user=agent,
                     message=f"amemo: {name}", origin=origin):
        return
    if to_uploads(conn, store.docs, object_id, Path(file), name or "file", digest, at) is None:
        raise ObjectError(f"{name}: the file is known, but its bytes could not be kept (no copy of version {n} "
                          "and no documents folder to put it in)", code="docs_unavailable")


def ingest(conn: psycopg.Connection, store: ObjectStore, docs: Path, path: str, *, agent: str) -> Version:
    """Файл из папки документов → объект и версия (правила — в описании модуля). Записи, которые цитировали его
    раньше, сверяются с ним (moved.arrived)."""
    from . import moved
    version = _ingest(conn, store, docs, path, agent=agent)
    moved.arrived(conn, store, version.digest)
    return version


def _ingest(conn: psycopg.Connection, store: ObjectStore, docs: Path, path: str, *, agent: str) -> Version:
    _require_autocommit(conn)
    _check_agent(agent)
    docs = Path(docs).resolve()
    path = _clean(path)
    _check_relative(path)
    file = _locate(docs, path)
    if file is None:
        raise ObjectError(f"{path}: no such file in the documents folder")
    if places.online_only(file):
        raise _online_only(path)
    key = path_key(path)
    name = _nfc(file.name)          # имя самого файла: у ссылки без расширения текст извлекался бы как у «без текста»
    try:
        with open(file, "rb") as f:
            before = os.fstat(f.fileno())
            digest = "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
            st = os.fstat(f.fileno())
            size = st.st_size
    except OSError as e:
        raise ObjectError(f"{path}: the file is not readable ({e.strerror or e})", code="not_readable") from e
    if (before.st_size, before.st_mtime_ns) != (st.st_size, st.st_mtime_ns):
        # файл записывали, пока считался digest: такого содержимого не было ни у одного файла
        raise ObjectError(f"{path}: the file is changing — cite it again when it is written")
    _remember(file, st, digest)                        # locate не перечитает файл, пока он тот же
    with conn.transaction():
        # агент — до блокировки объектов, как в submit (разд. 7.5, шаг 1): пункты новой версии пишутся от его имени
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        at = _lock(conn)
        # копия — только на сервере команды (участники берут байты оттуда, http_sync); личная база файл отмечает
        # и не копирует, и у записи прямо в облачный кристалл тоже: место файла записано, его байты находит locate
        copies = _team_server(conn)
        if copies:
            # под блокировкой: корень создаёт и чинит после сбоя один процесс (init_store)
            init_store(conn, store)
        team = TEAM_OBJECTS.get()
        if team is not None:
            # командная запись: свой объект копии; путь документов остаётся за личным объектом
            return _team_file(conn, store, team, file, name, digest, size, at, agent, copy=copies, st=st)
        row = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s "
                           f"ORDER BY {personal_first(conn)} LIMIT 1", (digest,)).fetchone()
        if row is not None:
            _add_path(conn, key, row[0], at)
            if copies:
                # сервер команды отдаёт участникам только копии: известная версия без копии получает её сейчас
                keep_bytes(conn, store, row[0], row[1], file, name, digest, agent=agent, at=at)
            else:
                places.note(conn, row[0], row[1], file, added_by=agent, at=at, st=st)
            return Version(row[0], row[1], digest, "file", created=False)
        row = conn.execute("SELECT object_id FROM object_path WHERE path = %s", (key,)).fetchone()
        if row is not None:
            object_id = row[0]
            n = conn.execute("SELECT max(n) + 1 FROM object_version WHERE object_id = %s", (object_id,)).fetchone()[0]
        else:
            object_id, n = uuid7(), 1
            conn.execute("INSERT INTO object (id, kind, original_name, media_type, created_at) "
                         "VALUES (%s, 'file', %s, %s, %s)", (object_id, name, mimetypes.guess_type(name)[0], at))
            _add_path(conn, key, object_id, at)
        conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                     "VALUES (%s, 'file', %s, %s, %s, %s)", (object_id, n, digest, size, at))
        if n > 1:
            # в той же транзакции: версия и пункты пересмотра фиксируются вместе (разд. 8.8)
            review.on_new_version(conn, object_id, n, agent=agent, at=at)
        if copies and not _store_in_row(conn, store, object_id, n, file, name, digest, user=agent,
                                        message=f"amemo: {key}", origin="attachment"):
            # the store holds n already (a try that failed after its copy): the same content is taken, other is not
            from . import copies as copies_
            copies_.add(conn, store, object_id, n, file, name, digest, user=agent, message=f"amemo: {key}",
                        origin="attachment")
        else:
            places.note(conn, object_id, n, file, added_by=agent, at=at, st=st)
            if not copies and n > 1:
                # «Хранить копию» was pressed for this document: its new version is kept too (6.7)
                from . import copies as copies_
                copies_.follow(conn, store, object_id, n, file, name, digest, by=agent)
    return Version(object_id, n, digest, "file", created=True)


READ_IN_MEMORY = 256 * 1024 * 1024     # до этого размера отпечаток берётся из байтов, прочитанных один раз (6.1)


@dataclass
class AddedFile:
    version: Version
    changing: bool          # файл менялся, пока читался: текст выброшен, строка показывает «Меняется»
    pages: int | None       # число прочитанных страниц текста (None — текста нет или выброшен)


# the text could not be read this time (a fault of OCR or of the disk, not «no text»): nothing is stored, and
# extraction reads the file again when the text is needed
_NOT_READ = sources.Extracted(None)


def _read_once(file: Path, only: tuple[int, ...] | None = None, suffix: str | None = None, *,
               text: bool = True, online: bool = False) -> tuple[str, os.stat_result, sources.Extracted | None]:
    """Отпечаток и текст файла (раздел 6.1). До READ_IN_MEMORY байты читаются один раз в память, отпечаток — из
    них; текст читается из файла, и размер и время до и после сверяются. Больше — отпечаток берётся ещё раз после
    текста. Файл менялся — текст None (вызывающий показывает «Меняется»); отпечаток — до чтения текста. text=False —
    только отпечаток (_NOT_READ). online — файл, который облачный диск держит только в сети, тоже читать (чтение его
    скачивает): только по нажатию человека."""
    if not online and places.online_only(file):
        raise _online_only(file.name)
    try:
        with open(file, "rb") as f:
            before = os.fstat(f.fileno())
            if before.st_size <= READ_IN_MEMORY:
                digest = "sha256:" + hashlib.sha256(f.read()).hexdigest()
            else:
                digest = "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
    except OSError as e:
        raise ObjectError(f"{file.name}: the file is not readable ({e.strerror or e})", code="not_readable") from e
    got = _NOT_READ
    if text:
        try:
            got = sources.extract_text(file, suffix, only=only) if only is not None else \
                sources.extract_text(file, suffix)
        except (OSError, sources.OcrError, ValueError, RuntimeError):
            pass
    try:
        after = file.stat()
    except OSError:
        return digest, before, None
    if (after.st_size, after.st_mtime_ns) != (before.st_size, before.st_mtime_ns):
        return digest, before, None
    if before.st_size > READ_IN_MEMORY and _file_digest(file, before.st_size) != digest:
        return digest, before, None
    return digest, before, got


def _keep_text(conn, digest: str, got: sources.Extracted, at: datetime) -> int | None:
    """Текст страниц прочитанных байт → object_text, если у отпечатка текста ещё нет (текст не кэш: прежний не
    заменяется), и число страниц → object_facts. Число прочитанных страниц или None."""
    if conn.execute("SELECT 1 FROM object_text WHERE digest = %s LIMIT 1", (digest,)).fetchone() is not None:
        return None
    if _zotero_held(conn, digest):          # документ из Zotero: его текст в Zotero, второй копии нет (6.8)
        return None
    from . import page_text
    if page_text.forgotten(conn, digest):
        return got.total if got.numbers is not None else (len(got.pages) if got.pages is not None else None)
    numbers = list(got.numbers) if got.numbers is not None else None
    if got.pages is not None:
        pages = [_nfc(p.replace("\x00", "")) for p in got.pages]
        nums = numbers if numbers is not None else list(range(1, len(pages) + 1))
        rows = [(digest, k, t, "ocr" if k in got.ocr else "image" if k in got.image else "layer")
                for k, t in zip(nums, pages)]
    else:
        rows = [(digest, 0, "", "image" if got.ocr_unavailable else "none")]
    with conn.cursor() as cur:
        cur.executemany("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, %s, %s, %s) "
                        "ON CONFLICT DO NOTHING", rows)
    if got.pages is None:
        return None
    if numbers is None:
        from . import same_text
        same_text.remember(conn, digest, got.pages)        # the fast path of «the same text» (lit-9, 6.6)
    count = got.total if numbers is not None else len(got.pages)
    read = numbers if numbers is not None else list(range(1, count + 1))
    if conn.execute("SELECT to_regclass('object_facts')").fetchone()[0] is not None:
        conn.execute("INSERT INTO object_facts (digest, pages, read_pages, read_at) VALUES (%s, %s, %s::jsonb, %s) "
                     "ON CONFLICT (digest) DO UPDATE SET pages = EXCLUDED.pages, read_pages = EXCLUDED.read_pages, "
                     "read_at = EXCLUDED.read_at", (digest, count, "[" + ",".join(map(str, read)) + "]", at))
    return count


COVER_PAGES = (1, 2, -1)      # страницы карточки: первые две и последняя (раздел 6.1)


def add_file(conn: psycopg.Connection, store: ObjectStore, file: Path, *, agent: str,
             only: tuple[int, ...] | None = None, text: bool = True, online: bool = False) -> AddedFile:
    """«Добавить»: файл из любой папки (путь уже прошёл places.allowed) → объект и версия (описание модуля). only —
    читать только эти страницы PDF (папка, lit-7: COVER_PAGES); остальные дочитывает extraction, когда нужны.
    text=False — страниц сейчас не читать вовсе (перенос заметок, amemo.migrate): их прочтёт extraction. online — как
    у _read_once: перенос нажал человек, и файл облачного диска скачивается, как заметки и картинки рядом с ним."""
    from . import moved
    _require_autocommit(conn)
    _check_agent(agent)
    file = Path(file)
    name = _nfc(file.name)
    digest, st, got = _read_once(file, only, text=text, online=online)
    if not text and conn.execute(
            "SELECT EXISTS (SELECT 1 FROM object_place WHERE kind = 'path' AND key = %s AND gone_at IS NULL) AND NOT "
            "EXISTS (SELECT 1 FROM object_version WHERE digest = %s)", (places.form(file).key, digest)).fetchone()[0]:
        # an edited document: its text decides the questions below
        digest, st, got = _read_once(file, only, online=online)
    _remember(file, st, digest)
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        at = _lock(conn)
        if _team_server(conn):
            raise ObjectError("a team server adds no file from a path", code="unavailable")
        row = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s "
                           f"ORDER BY {personal_first(conn)} LIMIT 1", (digest,)).fetchone()
        try:
            key = places.form(file).key
        except places.NoDistro:
            key = None
        # the same path with new bytes (edited in place) is a new version of its own object, as in ingest (6.6)
        same = conn.execute("SELECT p.object_id FROM object_place p WHERE p.kind = 'path' AND p.key = %s "
                            "AND p.gone_at IS NULL AND NOT EXISTS (SELECT 1 FROM sync_object s "
                            "WHERE s.object_id = p.object_id)", (key,)).fetchone() if key and row is None else None
        if row is not None:
            version = Version(row[0], row[1], digest, "file", created=False)
        elif same is not None:
            n = conn.execute("SELECT max(n) + 1 FROM object_version WHERE object_id = %s", (same[0],)).fetchone()[0]
            conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                         "VALUES (%s, 'file', %s, %s, %s, %s)", (same[0], n, digest, st.st_size, at))
            version = Version(same[0], n, digest, "file", created=True)
        else:
            object_id = uuid7()
            conn.execute("INSERT INTO object (id, kind, original_name, media_type, created_at) "
                         "VALUES (%s, 'file', %s, %s, %s)", (object_id, name, mimetypes.guess_type(name)[0], at))
            conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                         "VALUES (%s, 'file', 1, %s, %s, %s)", (object_id, digest, st.st_size, at))
            version = Version(object_id, 1, digest, "file", created=True)
        places.note(conn, version.object_id, version.n, file, added_by=agent, at=at, st=st)
        pages = _keep_text(conn, digest, got, at) if got is not None and got is not _NOT_READ else None
        if same is not None and row is None:
            # the same text as the version before: no questions, as on «Проверить файлы» (6.6, moved-select-5)
            moved.questions(conn, version.object_id, version.n - 1, version.n, got, agent=agent, at=at)
    moved.arrived(conn, store, digest)
    return AddedFile(version, got is None, pages)


def add_held(conn: psycopg.Connection, file: Path, name: str, *, agent: str, place: Path | None = None,
             only: tuple[int, ...] | None = None) -> AddedFile:
    """Байты без пути (held.take, lit-8) → объект и версия, текст из тех же байт (only — как у add_file); места нет.
    place — файл с теми же байтами во временной папке или корзине: место записывается, а байты всё равно держатся."""
    _require_autocommit(conn)
    _check_agent(agent)
    # the bytes lie under a temporary name (<uuid>.part): they are read by the name the person dropped
    digest, st, got = _read_once(Path(file), only, PurePosixPath(name).suffix or None)
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        at = _lock(conn)
        row = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s "
                           f"ORDER BY {personal_first(conn)} LIMIT 1", (digest,)).fetchone()
        if row is not None:
            version = Version(row[0], row[1], digest, "file", created=False)
        else:
            object_id = uuid7()
            conn.execute("INSERT INTO object (id, kind, original_name, media_type, created_at) "
                         "VALUES (%s, 'file', %s, %s, %s)", (object_id, name, mimetypes.guess_type(name)[0], at))
            conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                         "VALUES (%s, 'file', 1, %s, %s, %s)", (object_id, digest, st.st_size, at))
            version = Version(object_id, 1, digest, "file", created=True)
        if place is not None:
            places.note(conn, version.object_id, version.n, place, added_by=agent, at=at)
        elif not conn.execute("SELECT 1 FROM object_place WHERE object_id = %s AND n = %s AND kind = 'path' LIMIT 1",
                              (version.object_id, version.n)).fetchone():
            # a place that is already gone: the version is a file of the person without a copy (the backup looks
            # for it outside the store, person_only keeps it from programs), «Без места» while the bytes are held
            # and «Не найден» after «Удалить»; places.live never opens it, and its folder never exists (moved)
            conn.execute("INSERT INTO object_place (id, object_id, n, kind, host, value, key, added_by, added_at, "
                         "gone_at) VALUES (%s, %s, %s, 'path', 'posix', %s, %s, %s, %s, %s)",
                         (uuid7(), version.object_id, version.n, f"/.amemo-held/{digest}", f"/.amemo-held/{digest}",
                          agent, at, at))
        pages = _keep_text(conn, digest, got, at) if got is not None and got is not _NOT_READ else None
    return AddedFile(version, got is None, pages)


def add_zotero_file(conn: psycopg.Connection, store: ObjectStore, file: Path, *, agent: str, library: str,
                    key: str) -> Version:
    """«Прочитать файлы» (lit-35): файл вложения Zotero (путь уже прошёл zotero.files.resolve) → объект и версия без
    текста и без места пути: место — Zotero (library, key), отпечатки — SHA-256 и md5 (сравнение с Zotero).
    Те же байты уже есть — их версия получает место Zotero."""
    _require_autocommit(conn)
    _check_agent(agent)
    file = Path(file)
    name = _nfc(file.name)
    sha, md5 = hashlib.sha256(), hashlib.md5()      # noqa: S324 — md5 только для сравнения с md5 Zotero
    try:
        with open(file, "rb") as f:
            st = os.fstat(f.fileno())
            for chunk in iter(lambda: f.read(1 << 20), b""):
                sha.update(chunk)
                md5.update(chunk)
    except OSError as e:
        raise ObjectError(f"{file.name}: the file is not readable ({e.strerror or e})", code="not_readable") from e
    digest = "sha256:" + sha.hexdigest()
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        at = _lock(conn)
        if _team_server(conn):
            raise ObjectError("a team server reads no file of Zotero", code="unavailable")
        row = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s "
                           f"ORDER BY {personal_first(conn)} LIMIT 1", (digest,)).fetchone()
        if row is not None:
            version = Version(row[0], row[1], digest, "file", created=False)
        else:
            object_id = uuid7()
            conn.execute("INSERT INTO object (id, kind, original_name, media_type, created_at) "
                         "VALUES (%s, 'file', %s, %s, %s)", (object_id, name, mimetypes.guess_type(name)[0], at))
            conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                         "VALUES (%s, 'file', 1, %s, %s, %s)", (object_id, digest, st.st_size, at))
            version = Version(object_id, 1, digest, "file", created=True)
        place = places.note_zotero(conn, version.object_id, version.n, library, key, at=at)
        conn.execute("UPDATE object_place SET size = %s, mtime_ns = %s WHERE id = %s",
                     (st.st_size, st.st_mtime_ns if st.st_mtime_ns > 0 else None, place))
        conn.execute("INSERT INTO object_facts (digest, md5) VALUES (%s, %s) ON CONFLICT (digest) DO UPDATE "
                     "SET md5 = EXCLUDED.md5", (digest, md5.hexdigest()))
    from . import moved
    moved.arrived(conn, store, digest)
    return version


def person_only(conn: psycopg.Connection, object_id: uuid.UUID | str) -> bool:
    """Правило 4 раздела 6.2: содержимое, текст и лист этого файла — только человеку. Личная база; файл человек
    добавил не из папки документов (место, которое записал человек, или место Zotero, и ни одного пути в папке
    документов); галочки «Для агентов» нет. Сервер команды, файлы обмена и подборки (у них нет места человека) —
    как раньше: False."""
    try:
        object_id = object_uuid(object_id)
    except ValueError:
        return False
    if _team_server(conn) or conn.execute("SELECT to_regclass('object_place')").fetchone()[0] is None:
        return False
    row = conn.execute(
        # a file from Zotero is the person's as well (9.4, 11.2): programs read it only with «Для агентов»; a place
        # found by md5 for a file of the exchange or a kept attachment does not close it
        "SELECT EXISTS (SELECT 1 FROM object_place WHERE object_id = %s AND (kind = 'path' "
        "AND starts_with(coalesce(added_by, ''), 'person:') OR kind = 'zotero' "
        "AND NOT EXISTS (SELECT 1 FROM sync_object WHERE object_id = %s) "
        "AND NOT EXISTS (SELECT 1 FROM object_copy WHERE object_id = %s))), "
        "EXISTS (SELECT 1 FROM object_path WHERE object_id = %s), "
        "EXISTS (SELECT 1 FROM object_agents WHERE object_id = %s)", (object_id,) * 5).fetchone()
    return bool(row[0]) and not row[1] and not row[2]


def set_agents(conn: psycopg.Connection, object_id: uuid.UUID | str, allowed: bool, *, by: str) -> bool:
    """Галочка «Для агентов» у документа: строка object_agents есть — программы читают файл. Вернуть новое значение."""
    object_id = object_uuid(object_id)
    with conn.transaction():
        if conn.execute("SELECT 1 FROM object WHERE id = %s AND kind = 'file'", (object_id,)).fetchone() is None:
            raise ObjectError(f"obj:{object_id}: no such file", code="not_found")
        if allowed:
            conn.execute("INSERT INTO object_agents (object_id, allowed_at, by) VALUES (%s, %s, %s) "
                         "ON CONFLICT (object_id) DO NOTHING", (object_id, _now(), by))
        else:
            conn.execute("DELETE FROM object_agents WHERE object_id = %s", (object_id,))
    return allowed


def agents_allowed(conn: psycopg.Connection, object_id: uuid.UUID) -> bool:
    if conn.execute("SELECT to_regclass('object_agents')").fetchone()[0] is None:
        return False
    return conn.execute("SELECT 1 FROM object_agents WHERE object_id = %s", (object_id,)).fetchone() is not None


def _team_file(conn, store, remote, file: Path, name: str, digest: str, size: int, at, agent: str, *,
               copy: bool, st: os.stat_result | None = None) -> Version:
    """Файл командной записи (под OBJECTS_LOCK вызывающего): объект копии с этим содержимым или новый объект с одной
    версией. copy — байты копируются в хранилище (сервер команды, вложение перенесённой заметки: другого дома у
    файла нет); иначе записывается место файла (lit-3), и запись в облачный кристалл копии не оставляет."""
    row = _team_object(conn, remote, "file", digest=digest)
    if row is not None:
        if not copy:
            places.note(conn, row[0], row[1], file, added_by=agent, at=at, st=st)
        return Version(row[0], row[1], digest, "file", created=False)
    object_id = uuid7()
    conn.execute("INSERT INTO object (id, kind, original_name, media_type, created_at) VALUES (%s, 'file', %s, %s, %s)",
                 (object_id, name, mimetypes.guess_type(name)[0], at))
    conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                 "VALUES (%s, 'file', 1, %s, %s, %s)", (object_id, digest, size, at))
    _own(conn, remote, object_id)
    if copy:
        from . import copies
        copies.add(conn, store, object_id, 1, file, name, digest, user=agent, message=f"amemo: team copy of {name}",
                   origin="attachment")
    else:
        places.note(conn, object_id, 1, file, added_by=agent, at=at, st=st)
    return Version(object_id, 1, digest, "file", created=True)


def store_file(conn: psycopg.Connection, store: ObjectStore, file: Path, name: str, *, agent: str) -> Version:
    """Файл не из папки документов (вложение перенесённой заметки, amemo.migrate) → объект и версия, без пути
    в object_path: путь чужой папки не должен стать ключом пути документов. Такое содержимое (digest) уже есть — та
    же версия (created False); иначе новый объект с одной версией и копией в хранилище. Блокировка и порядок — как у
    ingest; записи, которые цитировали файл раньше, тоже сверяются с ним (moved.arrived)."""
    from . import moved
    version = _store_file(conn, store, file, name, agent=agent)
    moved.arrived(conn, store, version.digest)
    return version


def _store_file(conn: psycopg.Connection, store: ObjectStore, file: Path, name: str, *, agent: str) -> Version:
    _require_autocommit(conn)
    _check_agent(agent)
    name = _nfc(PurePosixPath(_clean(name)).name) or "file"
    try:
        with open(file, "rb") as f:
            digest = "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
            size = os.fstat(f.fileno()).st_size
    except OSError as e:
        raise ObjectError(f"{name}: the file is not readable ({e.strerror or e})", code="not_readable") from e
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        at = _lock(conn)
        init_store(conn, store)
        team = TEAM_OBJECTS.get()
        if team is not None:
            return _team_file(conn, store, team, Path(file), name, digest, size, at, agent, copy=True)
        row = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s "
                           f"ORDER BY {personal_first(conn)} LIMIT 1", (digest,)).fetchone()
        if row is not None:
            # известный digest — ещё не копия (файл на месте мог уйти): вложение из чужой папки amemo хранит само
            keep_bytes(conn, store, row[0], row[1], Path(file), name, digest, agent=agent, at=at)
            return Version(row[0], row[1], digest, "file", created=False)
        object_id = uuid7()
        conn.execute("INSERT INTO object (id, kind, original_name, media_type, created_at) "
                     "VALUES (%s, 'file', %s, %s, %s)", (object_id, name, mimetypes.guess_type(name)[0], at))
        conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                     "VALUES (%s, 'file', 1, %s, %s, %s)", (object_id, digest, size, at))
        from . import copies
        copies.add(conn, store, object_id, 1, Path(file), name, digest, user=agent, message=f"amemo: {name}",
                   origin="attachment")
    return Version(object_id, 1, digest, "file", created=True)


UPLOADS = "Загрузки"                     # папка загрузок в папке документов: путь по умолчанию — Загрузки/<имя>
# os.link не умеет здесь ссылку (файловая система без жёстких ссылок, другой том) — тогда os.replace после проверки
NO_LINKS = frozenset({errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP, errno.EXDEV})


def _digest(file: Path) -> str:
    with open(file, "rb") as f:
        return "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()


def upload_path(path: str | None, filename: str | None) -> str:
    """Путь загрузки в папке документов: path, иначе Загрузки/<имя файла> (имя — последняя часть того, что прислал
    браузер). Ключ — в NFC, «\\» — «/», без «.» и «..», не абсолютный; иначе ObjectError (invalid)."""
    if path is not None and path.strip():
        rel = _clean(path)
    else:
        name = PurePosixPath(_clean(filename or "")).name
        if not name or name in (".", ".."):
            raise ObjectError("upload: the file has no name — pass path", code="invalid")
        rel = f"{UPLOADS}/{name}"
    _check_relative(rel)
    key = _nfc(posixpath.normpath(rel))
    if key in ("", "."):
        raise ObjectError(f"{rel}: a file path in the documents folder is required", code="invalid")
    return key


def docs_root(docs: Path | None) -> Path:
    """Папка документов для загрузки: не задана или не папка — ObjectError(docs_unavailable)."""
    if docs is None or not _is(Path.is_dir, Path(docs)):
        raise ObjectError("the documents folder is unavailable: set AMEMO_DOCS (the folder must exist)",
                          code="docs_unavailable")
    return Path(docs).resolve()


def upload(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, part: Path, path: str, *,
           agent: str) -> tuple[Version, bool]:
    """Положить загруженный файл part (временный, в папке документов) по пути path и принять его (ingest).
    Ответ — версия и True, если файл записан сейчас.

    - по пути уже лежит тот же файл (тот же digest) — его ingest, part не нужен;
    - по пути лежит другой файл или папка — ObjectError(path_taken), файл на диске не тронут;
    - иначе part становится файлом по пути одним шагом (os.link — не затирает того, кто успел раньше; где ссылок
      нет, NO_LINKS, — os.replace после проверки; длинное имя — too_long, прочий сбой — docs_unavailable) и
      разбирается ingest; сбой ingest удаляет записанный файл. Если то же содержимое уже есть у объекта по другому
      пути, ingest новой версии не создаёт — второй элемент ответа False (200, а не 201).
    part удаляется в любом случае."""
    root = docs_root(docs)
    try:
        key = upload_path(path, None)
        target = sources.safe_join(root, key)
        if target is None:
            raise ObjectError(f"{key}: the path leads out of the documents folder", code="invalid")
        digest = _digest(part)

        def same() -> bool:
            """По пути уже есть файл: тот же (digest) — True, его и принять; другой файл или папка — path_taken."""
            existing = _locate(root, key, Path.exists) or (target if os.path.lexists(target) else None)
            if existing is None:
                return False
            if not _is(Path.is_file, existing) or _digest(existing) != digest:
                raise ObjectError(f"{key}: another file or folder is already at this path — choose another path",
                                  code="path_taken")
            return True

        if same():
            return ingest(conn, store, root, key, agent=agent), False
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
        except (FileExistsError, NotADirectoryError) as e:
            raise ObjectError(f"{key}: a part of the path is a file, not a folder", code="path_taken") from e
        except OSError as e:
            raise ObjectError(f"{key}: the folder for the file cannot be created ({e.strerror or e})",
                              code="docs_unavailable") from e
        try:
            os.link(part, target)                     # не затирает файл, который успел появиться
        except FileExistsError:
            if not same():
                raise ObjectError(f"{key}: the path was taken during the upload — try again", code="path_taken") from None
            return ingest(conn, store, root, key, agent=agent), False
        except OSError as e:
            if e.errno == errno.ENAMETOOLONG:
                raise ObjectError(f"{key}: the file name or the path is too long", code="too_long") from None
            if e.errno not in NO_LINKS:
                raise ObjectError(f"{key}: the file cannot be written to the documents folder ({e.strerror or e})",
                                  code="docs_unavailable") from None
            if same():                                # в этой файловой системе нет жёстких ссылок
                return ingest(conn, store, root, key, agent=agent), False
            os.replace(part, target)
        try:
            # файл записан, но такое содержимое уже есть у объекта по другому пути: ingest не создаёт версию — 200
            v = ingest(conn, store, root, key, agent=agent)
            return v, v.created
        except BaseException:
            target.unlink(missing_ok=True)
            raise
    finally:
        Path(part).unlink(missing_ok=True)


def adopt(conn: psycopg.Connection, store: ObjectStore, record: dict, *, files: dict[str, Path],
          agent: str) -> list[str]:
    """Принять объект из подборки (запись objects.jsonl, как её отдаёт lookup.get_object): строка object с тем же id,
    пути, версии по номеру; файлы версий (files: digest → путь к файлу) — в хранилище. Вернуть предупреждения.

    Существующие версии сверяются по digest: расхождение, другой вид объекта или digest у другого объекта —
    ObjectError, и ничего не записано. Версия без файла остаётся без копии: её источники получат вердикт no_file,
    пока файл не придёт (повторный adopt с файлом). Копии в хранилище идут подряд: файл версии, перед которой
    копии нет, не копируется — предупреждение; копия версии, которой база до вызова не знала (сбой прошлой
    попытки), сверяется заново. Путь — от корня папки документов вниз, как у ingest; занятый другим объектом
    остаётся за ним, а original_name, media_type, url существующего объекта — локальные (оба — предупреждение).
    Неверный id объекта или номер версии — ObjectError.
    Новая версия известного объекта ставит пункты source_changed, как у ingest. Блокировка и порядок — как у
    ingest: строки, копия, фиксация."""
    _require_autocommit(conn)
    _check_agent(agent)
    try:
        object_id = object_uuid(record.get("id", ""))
    except ValueError as e:                      # RecordError — для записей; здесь ошибка объекта
        raise ObjectError(f"object of the bundle: {e}") from e
    kind = record.get("kind")
    label = f"obj:{object_id}"
    for v in record.get("versions") or []:
        n = v.get("n") if isinstance(v, dict) else None
        if not isinstance(n, int) or isinstance(n, bool) or n < 1:
            raise ObjectError(f"{label}: version number {n!r} — an integer from 1 is required")
    versions = sorted(record.get("versions") or [], key=lambda v: v["n"])
    # «\\» — «/» до проверки: \\host\share\x.pdf становится //host/share/x.pdf и отклоняется как абсолютный
    paths = [_nfc(_clean(path)) for path in record.get("logical_paths") or []]
    for path in paths:
        _check_relative(path)                    # путь из чужой базы — тоже от корня папки документов вниз
    warnings: list[str] = []
    try:
        with conn.transaction():
            conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
            at = _lock(conn)
            if kind == "file":
                # под блокировкой, как у ingest, и даже без файлов в подборке: версии с digest в базе означают
                # корень хранилища — иначе следующая копия (ingest, adopt с файлом) сочла бы его неподключённым
                init_store(conn, store)
            row = conn.execute("SELECT kind, original_name, media_type, url FROM object WHERE id = %s",
                               (object_id,)).fetchone()
            if row is None:
                name = record.get("original_name")
                conn.execute("INSERT INTO object (id, kind, original_name, media_type, format_puid, url, "
                             "retrieved_at, created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                             (object_id, kind, _nfc(name) if name else None, record.get("media_type"),
                              record.get("format_puid"), record.get("url"), record.get("retrieved_at"), at))
            elif row[0] != kind:
                raise ObjectError(f"{label}: the kind is {row[0]}, in the bundle {kind}")
            else:
                for column, local in zip(("original_name", "media_type", "url"), row[1:]):
                    theirs = record.get(column)
                    if column == "original_name" and theirs:
                        theirs = _nfc(theirs)
                    if theirs is not None and theirs != local:
                        warnings.append(f"{label}: {column} {local!r}, in the bundle {theirs!r} — the local one stays")
            for key in paths:
                owner = conn.execute("SELECT object_id FROM object_path WHERE path = %s", (key,)).fetchone()
                if owner is None:
                    _add_path(conn, key, object_id, at)
                elif owner[0] != object_id:
                    warnings.append(f"{label}: the path {key} already belongs to the object obj:{owner[0]} — it stays with it")
            have = dict(conn.execute("SELECT n, digest FROM object_version WHERE object_id = %s", (object_id,)))
            copies: list[tuple[int, Path, str]] = []
            for v in versions:
                n, digest = v.get("n"), v.get("digest")
                if n in have:
                    if have[n] != digest:
                        raise ObjectError(f"{label}: the digest of version {n} does not match the local one")
                else:
                    if digest is not None:
                        owner = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s "
                                             f"ORDER BY {personal_first(conn)} LIMIT 1",
                                             (digest,)).fetchone()
                        if owner is not None:
                            raise ObjectError(f"{label}: the digest of version {n} already belongs to the object obj:{owner[0]} "
                                              f"(version {owner[1]})")
                    conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                                 "VALUES (%s, %s, %s, %s, %s, %s)",
                                 (object_id, kind, n, digest, v.get("size"), v.get("recorded_at") or at))
                    if isinstance(n, int) and n > 1:
                        review.on_new_version(conn, object_id, n, agent=agent, at=at)
                file = files.get(digest) if digest is not None else None
                if file is not None and kind == "file":
                    copies.append((n, Path(file), digest))
            for n, file, digest in copies:
                head = store.head(object_id)
                if n in have and _copy_file(store, object_id, n, digest) is not None:
                    continue                             # версию и её копию база знала до вызова (не место другой версии)
                # версия новая для базы, а копия уже есть (сбой прошлой попытки после копии): add_version сам
                # примет то же содержимое или откатит иное — как у ingest
                if head != n - 1 and not (head == n and n not in have):
                    if _find(conn, store, object_id, n)[0] is not None:
                        continue                         # эти байты здесь уже есть: копия или файл на месте
                    name = record.get("original_name") or file.name
                    # a team server reads only copies: the version goes into the store with its file in the places
                    # before it, as ingest does (review-train-1)
                    if _team_server(conn) and _store_in_row(conn, store, object_id, n, file, name, digest,
                                                            user=agent, message=f"amemo: adopt {label}",
                                                            origin="bundle"):
                        continue
                    # хранилище требует версии подряд: файл ложится в «Загрузки» со своим путём, ничего не пропадает
                    if to_uploads(conn, store.docs, object_id, file, name, digest, at) is None:
                        warnings.append(f"{label}: the file of version {n} is not kept — the store has no copy of "
                                        f"version {n - 1} and the documents folder is unavailable; sources of this "
                                        "version will stay without a file")
                    continue
                from . import copies as copies_
                copies_.add(conn, store, object_id, n, file, record.get("original_name") or file.name, digest,
                           user=agent, message=f"amemo: adopt {label}", origin="bundle")
    except (psycopg.errors.IntegrityError, psycopg.errors.DataError) as e:      # ограничения таблиц, неверные даты
        raise ObjectError(f"{label}: the object record is not accepted: {e.diag.message_primary}") from e
    from . import moved
    for _, _, digest in copies:
        moved.arrived(conn, store, digest)
    return warnings


def _without_file(conn, kind: str, value: str, retrieved_at: date | None) -> Version:
    _require_autocommit(conn)
    column = "url" if kind == "web" else "original_name"
    value = _nfc(value.strip())
    if not value:
        raise ObjectError("an empty address or name of a source")
    if "\x00" in value:
        raise ObjectError(f"{value!r}: a NUL character in the address or the name of a source")
    with conn.transaction():
        at = _lock(conn)
        team = TEAM_OBJECTS.get()
        if team is not None:
            row = _team_object(conn, team, kind, column=column, value=value)
        else:
            row = conn.execute(f"SELECT id FROM object WHERE kind = %s AND {column} = %s "
                               f"ORDER BY {personal_first(conn, 'id')} LIMIT 1",
                               (kind, value)).fetchone()
        if row is not None:
            return Version(row[0], 1, None, kind, created=False)
        object_id = uuid7()
        conn.execute(f"INSERT INTO object (id, kind, {column}, retrieved_at, created_at) VALUES (%s, %s, %s, %s, %s)",
                     (object_id, kind, value, (retrieved_at or date.today()) if kind == "web" else None, at))
        conn.execute("INSERT INTO object_version (object_id, kind, n, recorded_at) VALUES (%s, %s, 1, %s)",
                     (object_id, kind, at))
        if team is not None:
            _own(conn, team, object_id)
    return Version(object_id, 1, None, kind, created=True)


def web(conn: psycopg.Connection, url: str, *, retrieved_at: date | None = None) -> Version:
    """Страница сайта: одна на адрес; дата обращения — первая (по умолчанию сегодня по часам сервера)."""
    return _without_file(conn, "web", url, retrieved_at)


def message(conn: psycopg.Connection, title: str) -> Version:
    """Письмо или переписка: одна на название («Письмо ООО «Ромашка» от 12.03.2024»)."""
    return _without_file(conn, "message", title, None)


def _team_server(conn) -> bool:
    from . import team
    return team.initialised(conn)


def _before_team(conn, object_id: uuid.UUID, n: int) -> bool:
    """Версия записана до того, как база стала сервером команды (meta.team.since)."""
    row = conn.execute("SELECT date_trunc('second', v.recorded_at) <= (SELECT (value ->> 'since')::timestamptz FROM meta "
                       "WHERE key = 'team') "
                       "FROM object_version v WHERE v.object_id = %s AND v.n = %s", (object_id, n)).fetchone()
    return bool(row and row[0])


def copy_in_place(conn: psycopg.Connection, store: ObjectStore, *, agent: str) -> list[dict]:
    """Перед режимом команды: каждая версия, найденная на месте, — копией в хранилище, по порядку номеров, пока номера
    идут подряд (хранилище держит версии подряд). Ответ — версии, которые скопировать не удалось: {object, n, name}.
    Отказа нет: старая редакция часто ушла навсегда (рецензия lost-3, readers-4)."""
    _require_autocommit(conn)
    left: list[dict] = []
    with conn.transaction():
        _lock(conn)
        # the person turns the base into a team server: the root is made even when an old edition is gone (had_copies
        # cannot tell a lost copy from a file edited in place until lit-10a); what is not copied is listed
        store.init(create=True)
        _store_made(conn)
        rows = conn.execute("SELECT v.object_id, v.n, v.digest, o.original_name FROM object_version v "
                            "JOIN object o ON o.id = v.object_id WHERE v.digest IS NOT NULL "
                            "ORDER BY v.object_id, v.n").fetchall()
        for object_id, n, digest, name in rows:
            if _copy_file(store, object_id, n, digest) is not None:
                continue
            found, how = _find(conn, store, object_id, n)
            if found is not None:
                try:
                    if _store_in_row(conn, store, object_id, n, found, name or "file", digest, user=agent,
                                     message="amemo team init: the file in place is copied", origin="attachment"):
                        continue
                except StoreError as e:
                    # the store could not be written (a full or read-only disk): team mode is not switched on, a
                    # rerun skips what is copied already (second reading r2-team-1)
                    if isinstance(e.__cause__, OSError):
                        raise
            left.append({"object": str(object_id), "n": n, "name": name})
    return left


def require_accepted(conn, path: str) -> None:
    """Сервер команды не открывает файл папки документов по пути, который прислал участник (источник записи,
    отметка документа): только файл, уже принятый службой (загрузка через интерфейс — object_path). Иначе участник
    заставил бы сервер прочесть и выдать читателям любой файл папки документов сервера. Вне режима команды — ничего."""
    if not _team_server(conn):
        return
    key = path_key(path)
    if conn.execute("SELECT 1 FROM object_path WHERE path = %s", (key,)).fetchone() is None:
        raise ObjectError(f"{path}: on a team server a document is a file uploaded to the server, and this path is "
                          "not one — upload the file, or cite an object (obj:)", code="not_found")


def _resolve_path(conn, store, docs, path: str, agent: str) -> Version:
    """Существующий файл или путь, похожий на файл, — файл (нет файла — ошибка); адрес — сайт; иначе — переписка.

    Не переписка, а ошибка с подсказкой: путь к файлу без расширения, папка, путь в существующую папку (по первой
    части пути, имена в NFC), домен без схемы. Проверки папок — раньше адреса: папка «example.org» — это папка."""
    docs, raw, path = Path(docs).resolve(), path.strip(), _clean(path)
    _check_relative(path)
    if _locate(docs, path) is not None or sources.looks_like_file(path):
        require_accepted(conn, path)
        return ingest(conn, store, docs, path, agent=agent)
    for suffix in GUESS_SUFFIXES:
        if _locate(docs, path + suffix) is not None:
            raise ObjectError(f"{path}: no such file in the documents folder — maybe «{path}{suffix}»?")
    if _locate(docs, path, Path.is_dir) is not None:
        raise ObjectError(f"{path}: this is a folder, not a file")
    if "/" in path and _locate(docs, PurePosixPath(path).parts[0], Path.is_dir) is not None:
        raise ObjectError(f"{path}: no such file in the documents folder")
    if URL.search(raw):
        return web(conn, raw)
    if DOMAIN.fullmatch(raw):
        raise ObjectError(f"{raw}: looks like a web address — give it with the scheme: https://{raw}")
    return message(conn, raw)


def resolve_sources(conn: psycopg.Connection, store: ObjectStore, docs: Path, payload: dict, *, agent: str) -> dict:
    """Тело атома или сущности, где у источников с path появились object, object_version и digest.

    Источник, у которого уже есть object, не трогается — его версию и digest проверяет запись (records.commit).
    Входное тело не меняется; ошибка — ObjectError с местом (sources[i])."""
    _check_agent(agent)
    if not payload.get("sources"):
        return payload
    out = []
    for i, source in enumerate(payload["sources"]):
        if source.get("object") or not source.get("path"):
            out.append(source)
            continue
        try:
            version = _resolve_path(conn, store, docs, source["path"], agent)
        except ObjectError as e:
            raise ObjectError(f"sources[{i}]: {e}") from e
        except StoreError as e:                  # сбой хранилища на сервере, а не ошибка в данных агента
            raise StoreError(f"sources[{i}]: {e}") from e
        resolved = {k: v for k, v in source.items() if k != "digest"}
        resolved |= {"object": version.ref, "object_version": version.n}
        if version.digest:
            resolved["digest"] = version.digest
        out.append(resolved)
    return {**payload, "sources": out}


def text(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID | str, n: int) -> list[str] | None:
    """Текст версии по страницам (у .md и .txt — одна страница), в NFC; None — у файла нет текста или объект
    без файла. Извлекается один раз на содержимое: кэш object_text по digest."""
    return extraction(conn, store, object_id, n).pages


def _from_cache(cached: list, total: int | None = None) -> sources.Extracted:
    """Текст версии из строк object_text (page, text, text_source). Номер страницы берётся из строки, не из места в
    списке (lit-7): страница, которой нет (прочитана часть, total — число страниц файла), — пустая строка, и такой
    ответ несёт numbers — номера прочитанных страниц: неполный текст не выдаётся за целый."""
    if cached[0][0] == 0:
        return sources.Extracted(None, ocr_unavailable=cached[0][2] == "image")
    image = frozenset(page for page, _, src in cached if src == "image")
    ocr = frozenset(page for page, _, src in cached if src == "ocr")
    last = max(total or 0, cached[-1][0])
    by_page = {page: text for page, text, _ in cached}
    pages = [by_page.get(i, "") for i in range(1, last + 1)]
    numbers = None if len(by_page) == last else tuple(sorted(by_page))
    return sources.Extracted(pages, ocr, image, bool(image), numbers=numbers, total=last if numbers else None)


def _facts_pages(conn, digest: str) -> tuple[int | None, list | None]:
    """(число страниц файла, номера прочитанных страниц) из object_facts; до 0070 и без строки — (None, None)."""
    if conn.execute("SELECT to_regclass('object_facts')").fetchone()[0] is None:
        return None, None
    row = conn.execute("SELECT pages, read_pages FROM object_facts WHERE digest = %s", (digest,)).fetchone()
    return (row[0], row[1]) if row else (None, None)


def extraction(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID | str, n: int, *,
               from_file: bool = False) -> sources.Extracted:
    """Текст версии с отметками OCR (sources.Extracted; pages None — текста нет или объект без файла), в NFC.
    Кэш object_text по digest хранит и происхождение страницы (text_source): layer — текстовый слой, ocr —
    распознано, image — скан, который нечем было распознать, none — текста нет (только page 0). Кэш со страницами
    image строится заново, как только OCR становится доступен (sources.ocr_languages).
    from_file — документ из Zotero читается из своего файла, а не из текста Zotero (сверка: текст Zotero может только
    подтвердить цитату, «не найдена» говорит файл)."""
    _require_autocommit(conn)
    object_id = object_uuid(object_id)
    row = conn.execute("SELECT v.digest, o.original_name FROM object_version v JOIN object o ON o.id = v.object_id "
                       "WHERE v.object_id = %s AND v.n = %s", (object_id, n)).fetchone()
    if row is None:
        raise ObjectError(f"obj:{object_id}: no version {n}", code="not_found")
    digest, name = row
    if digest is None:
        return sources.Extracted(None)
    cached = conn.execute("SELECT page, text, text_source FROM object_text WHERE digest = %s ORDER BY page",
                          (digest,)).fetchall()
    total, read = _facts_pages(conn, digest)
    # прочитана часть страниц (папка читает первые две и последнюю, lit-7): недостающие дочитываются сейчас
    partial = bool(cached) and cached[0][0] != 0 and total is not None and read is not None and len(read) < total
    if cached and not partial and not (any(src == "image" for _, _, src in cached) and sources.ocr_languages()):
        return _from_cache(cached, total)
    held = _zotero_held(conn, digest)
    if held and not cached and not from_file:
        # документ из Zotero (6.8): текст берётся для дела и не пишется — сначала текст Zotero, если он целый
        from .zotero import text as zotero_text
        whole = zotero_text.pages(conn, object_id, n)
        if whole is not None:
            return sources.Extracted(whole)
    try:
        file = locate(conn, store, object_id, n)
    except NotHere:
        if cached:                  # байтов здесь нет, а текст прочитан раньше: он и служит, распознавать нечего
            return _from_cache(cached, total)
        raise
    if held:
        return _read_only(file, digest, name, object_id, n, cached, total)
    if partial:
        return _read_rest(conn, digest, name, file, cached, total)
    # чтение выбирается по имени версии, а не по имени пути, который нашёл locate: те же байты под «a.pdf.bak»
    got = sources.extract_text(file, PurePosixPath(name).suffix if name else None)
    if got.pages is None and cached and cached[0][0] != 0:
        return _from_cache(cached)  # чтение без страниц не заменяет прочитанные страницы (П6.18)
    # текст пишется только для тех же байт: размер и время места — для открытия и показа, не для записи текста
    try:
        same = _digest(file) == digest
    except OSError:
        same = False
    if not same:
        if cached:
            return _from_cache(cached)
        raise NotHere(f"obj:{object_id} v{n}: the file found has other bytes")
    if got.pages is not None:
        got.pages = [_nfc(p.replace("\x00", "")) for p in got.pages]   # NUL в тексте PostgreSQL не хранит; NFC — после
        rows = [(digest, i + 1, t, "ocr" if i + 1 in got.ocr else "image" if i + 1 in got.image else "layer")
                for i, t in enumerate(got.pages)]
    else:
        rows = [(digest, 0, "", "image" if got.ocr_unavailable else "none")]
    from . import page_text
    if page_text.forgotten(conn, digest):
        return got                  # забытый текст читается только в память (lit-11, раздел 6.8)
    with conn.transaction(), conn.cursor() as cur:
        if cached:
            # сканы без OCR — теперь с ним (П6.19): заменяются только страницы-сканы; ни одна страница с текстом не
            # меняется. Текст страниц — не кэш (0070, amemo_text_guard): строка скана уходит только в транзакции
            # нового чтения тех же байт, и настройка живёт до её конца
            if cached[0][0] == 0:       # весь файл был сканом без текста: строка page 0 уступает страницам
                # распознано, а текста не нашлось (схема, фото) — none: распознавать его снова незачем
                scans, rows = ([0], rows) if got.pages is not None or not got.ocr_unavailable else ([], [])
            else:
                scans = [page for page, _, src in cached if src == "image"]
                fresh = {r[1]: r for r in rows}
                rows = [fresh[p] for p in scans if p in fresh and fresh[p][3] != "image"]
            if rows:
                cur.execute("SELECT set_config('amemo.text_forget', 'on', true)")
                cur.execute("DELETE FROM object_text WHERE digest = %s AND page = ANY(%s) AND text_source = 'image'",
                            (digest, [r[1] for r in rows] if scans != [0] else [0]))
                cur.execute("SELECT set_config('amemo.text_forget', 'off', true)")
            if scans != [0]:
                kept = {page: (page, text, src) for page, text, src in cached}
                kept.update({r[1]: (r[1], r[2], r[3]) for r in rows})
                got = _from_cache(sorted(kept.values()), total)
        cur.executemany("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, %s, %s, %s) "
                        "ON CONFLICT DO NOTHING", rows)
        if read is not None and got.pages is not None and got.numbers is None:
            # начатый по страницам скан (amemo/scans.py) прочитан здесь весь
            cur.execute("UPDATE object_facts SET pages = %s, read_pages = %s::jsonb WHERE digest = %s "
                        "AND jsonb_array_length(read_pages) < %s",
                        (len(got.pages), "[" + ",".join(str(i + 1) for i in range(len(got.pages))) + "]", digest,
                         len(got.pages)))
    return got


def _zotero_held(conn, digest: str) -> bool:
    if conn.execute("SELECT to_regclass('zotero_item')").fetchone()[0] is None:          # база до 0073
        return False
    from .zotero import files as zotero_files
    return zotero_files.held_digest(conn, digest)


def _read_only(file: Path, digest: str, name: str | None, object_id, n: int, cached: list,
               total: int | None) -> sources.Extracted:
    """Текст документа из Zotero из его файла — только в память (6.8): object_text не пишется. Текст, сохранённый
    раньше, чем документ попал в Zotero, остаётся и служит, где он есть."""
    got = sources.extract_text(file, PurePosixPath(name).suffix if name else None)
    try:
        same = _digest(file) == digest
    except OSError:
        same = False
    if not same:
        if cached:
            return _from_cache(cached, total)
        raise NotHere(f"obj:{object_id} v{n}: the file found has other bytes")
    if got.pages is None:
        return _from_cache(cached, total) if cached else got
    pages = [_nfc(p.replace("\x00", "")) for p in got.pages]
    if cached:
        by_page = {page: text for page, text, _ in cached}
        pages = [by_page.get(i + 1, t) for i, t in enumerate(pages)]
    return sources.Extracted(pages, got.ocr, got.image, got.ocr_unavailable)


def _read_rest(conn, digest: str, name: str | None, file: Path, cached: list, total: int) -> sources.Extracted:
    """Дочитать страницы, которых нет (прочитана часть, lit-7): весь текст из тех же байт; новые строки добавляются,
    прочитанные не меняются (текст не кэш, 0070). Байты другие или текста нет — то, что есть, с numbers."""
    got = sources.extract_text(file, PurePosixPath(name).suffix if name else None)
    try:
        same = _digest(file) == digest
    except OSError:
        same = False
    if not same or got.pages is None:
        return _from_cache(cached, total)
    pages = [_nfc(p.replace("\x00", "")) for p in got.pages]
    from . import page_text
    if page_text.forgotten(conn, digest):
        return sources.Extracted(pages, got.ocr, got.image, got.ocr_unavailable)
    have = {page for page, _, _ in cached}
    rows = [(digest, i + 1, t, "ocr" if i + 1 in got.ocr else "image" if i + 1 in got.image else "layer")
            for i, t in enumerate(pages) if i + 1 not in have]
    with conn.transaction(), conn.cursor() as cur:
        cur.executemany("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, %s, %s, %s) "
                        "ON CONFLICT DO NOTHING", rows)
        cur.execute("UPDATE object_facts SET pages = %s, read_pages = %s::jsonb, read_at = %s WHERE digest = %s",
                    (len(pages), "[" + ",".join(str(i + 1) for i in range(len(pages))) + "]", _now(), digest))
    by_page = {page: text for page, text, _ in cached}
    whole = [by_page.get(i + 1, t) for i, t in enumerate(pages)]      # прочитанное раньше остаётся как было
    return sources.Extracted(whole, got.ocr, got.image, got.ocr_unavailable)


def mark(conn: psycopg.Connection, object_id: uuid.UUID | str, status: str, *, agent: str,
         note: str | None = None) -> None:
    """Отметить, что из объекта атомизировано: parsed / partial / skipped и заметка. Прежние отметки остаются.

    Отметки одного объекта идут по очереди (блокировка строки объекта), и новая позже прежних, даже если часы ушли
    назад: последняя по времени — последняя записанная."""
    _require_autocommit(conn)
    object_id = object_uuid(object_id)
    if status not in STATUSES:
        raise ObjectError(f"status {status!r}: one of {', '.join(sorted(STATUSES))} is required")
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        if conn.execute("SELECT 1 FROM object WHERE id = %s FOR NO KEY UPDATE", (object_id,)).fetchone() is None:
            raise ObjectError(f"obj:{object_id}: no such object", code="not_found")
        last = conn.execute("SELECT max(changed_at) FROM object_status WHERE object_id = %s", (object_id,)).fetchone()[0]
        conn.execute("INSERT INTO object_status (id, object_id, status, note, agent, changed_at) "
                     "VALUES (%s, %s, %s, %s, %s, %s)",
                     (uuid7(), object_id, status, note, agent,
                      max(_now(), last + timedelta(microseconds=1)) if last else _now()))


SHEET_MAX_CELLS = 10_000                  # лист отдаётся окном: больше ячеек за раз не читаем
SHEET_WINDOW = (40, 12)                   # окно по умолчанию — первые 40 строк и 12 столбцов (A1:L40)
_RANGE = re.compile(r"^([A-Z]{1,3})([0-9]{1,7})(?::([A-Z]{1,3})([0-9]{1,7}))?$")


def _a1(cell_range: str) -> tuple[int, int, int, int]:
    """Диапазон A1 («B2:D10», «C3») → (первая строка, первый столбец, последняя строка, последний столбец)."""
    from openpyxl.utils import column_index_from_string

    m = _RANGE.match(cell_range.strip().replace("$", "").upper())
    if m is None:
        raise ObjectError(f"range {cell_range!r}: A1 notation is required, for example B2:D10", code="invalid")
    c1, r1, c2, r2 = m.group(1), int(m.group(2)), m.group(3) or m.group(1), int(m.group(4) or m.group(2))
    c1, c2 = column_index_from_string(c1), column_index_from_string(c2)
    if min(r1, r2) < 1 or max(r1, r2) > 1_048_576 or max(c1, c2) > 16_384 or r1 > r2 or c1 > c2:
        raise ObjectError(f"range {cell_range!r}: cells outside the sheet, or the start is right of and below the end", code="invalid")
    return r1, c1, r2, c2


def sheet(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID | str, n: int, name: str,
          cell_range: str | None = None) -> dict:
    """Ячейки листа xlsx версии n: {name, range, rows}; значения — как в тексте для сверки (extract._cell_text).

    cell_range в нотации A1. Размер окна считается как прямоугольник (строки, включая пустые, на столбцы) до
    чтения: больше SHEET_MAX_CELLS ячеек — ObjectError(code="too_large"), даже если в окне почти пусто.
    Без cell_range (None или пустая строка) — окно по умолчанию A1:L40, обрезанное по данным: range и rows
    кончаются на последней непустой строке и столбце; на пустом листе range — A1:L40, rows — []. Явный
    диапазон отдаётся целиком, пустые ячейки — "".
    Нет версии или листа — "not_found"; не книга xlsx, версия без файла или неверный диапазон — "invalid"."""
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter
    from openpyxl.utils.exceptions import InvalidFileException

    object_id = object_uuid(object_id)
    default = not cell_range or not cell_range.strip()
    r1, c1, r2, c2 = (1, 1, *SHEET_WINDOW) if default else _a1(cell_range)
    width, height = c2 - c1 + 1, r2 - r1 + 1
    if width * height > SHEET_MAX_CELLS:
        raise ObjectError(f"range {cell_range!r}: over {SHEET_MAX_CELLS} cells", code="too_large")
    row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s", (object_id, n)).fetchone()
    if row is None:
        raise ObjectError(f"obj:{object_id}: no version {n}", code="not_found")
    if row[0] is None:
        raise ObjectError(f"obj:{object_id}: version {n} has no file", code="invalid")
    file = locate(conn, store, object_id, n)      # StoreError — не «не книга»: _BAD_FILE ловит и RuntimeError
    source = None
    try:
        source = open(file, "rb")                 # the open file: openpyxl refuses held bytes, their name has no .xlsx
        wb = load_workbook(source, read_only=True, data_only=True)
    except (InvalidFileException, *extract._BAD_FILE) as e:
        if source is not None:
            source.close()
        raise ObjectError(f"obj:{object_id}: version {n} is not an xlsx workbook", code="invalid") from e
    try:
        wanted = _nfc(name).casefold()
        found = [ws for ws in wb.worksheets if ws.title == name] or \
                [ws for ws in wb.worksheets if _nfc(ws.title).casefold() == wanted]
        if not found:
            raise ObjectError(f"obj:{object_id}: version {n} has no sheet {name!r}", code="not_found")
        ws = found[0]
        ws.reset_dimensions()                       # заявленный размер листа в файле бывает неверным
        rows: list[list[str]] = []
        try:
            for line in ws.iter_rows(min_row=r1, max_row=r2, min_col=c1, max_col=c2):
                if len(rows) >= height:
                    break
                rows.append([extract._cell_text(c.value, getattr(c, "number_format", "")) for c in line][:width])
        except (InvalidFileException, *extract._BAD_FILE) as e:
            raise ObjectError(f"obj:{object_id}: version {n} is not readable as xlsx", code="invalid") from e
    finally:
        wb.close()
        source.close()
    # окно целиком, даже за краем данных: пустые ячейки — ""; каждая строка — свой список
    rows = [(r + [""] * width)[:width] for r in rows] + [[""] * width for _ in range(height - len(rows))]
    if default:                                     # обрезка по данным: пустой хвост строк и столбцов не отдаётся
        last_row = max((i + 1 for i, r in enumerate(rows) if any(r)), default=0)
        last_col = max((j + 1 for r in rows for j, v in enumerate(r) if v), default=0)
        if last_row:
            rows = [r[:last_col] for r in rows[:last_row]]
            r2, c2 = last_row, last_col
        else:
            rows = []
    return {"name": ws.title, "range": f"{get_column_letter(c1)}{r1}:{get_column_letter(c2)}{r2}", "rows": rows}
