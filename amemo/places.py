"""Места файлов (литература, lit-3; спецификация 2026-12-24-amemo-literature-design, разделы 4.2 и 6.4).

amemo не копирует файл, который цитирует: он записывает, где файл лежит (таблица object_place, 0070), и читает его
там. Место ищется по отпечатку версии, а не по id объекта: живое место у пути одно, а личный объект и объект
облачного кристалла с тем же файлом — два.

  this_side(), this_distro() — сторона этого процесса (win, wsl, posix) и имя его дистрибутива WSL (None — имя
    неизвестно: места внутри WSL тогда не пишутся и не открываются, имя не выдумывается).
  form(path, side=…, distro=…) — вид места, который не зависит от стороны (Form: host, value, key):
    win   — «C:/Docs/A.pdf»: буква диска заглавная, прямые косые, NFC; key — без регистра; приставка длинного пути
            (\\\\?\\, \\\\?\\UNC\\) в вид не входит;
    wsl   — «<дистрибутив>:/home/me/a.pdf»; служба в WSL, которая читает /mnt/c/…, пишет то же значение win, что и
            приложение Windows;
    posix — путь как есть, на машине без Windows.
  path_of(host, value, side=…, distro=…) — путь, который этот процесс может открыть, или None (с этой стороны место
    не достать: диск Windows с машины без Windows, другой дистрибутив).
  same_file(a, b) — два пути — один файл (os.path.samefile), без исключений.
  live(conn, digest, among=…) — живые места вида path у версий с этим отпечатком, сначала последние увиденные.
  reach(place, digest_of=…) — файл места, если он тот же: быстрая проверка — размер и время те же, что при записи
    места; иначе отпечаток берётся заново. Пути как есть нет — ищется по частям с именами в NFC (имя на диске
    Windows может быть разложенным: «й» из архива macOS). Другой файл или места нет — None.
  note(conn, object_id, n, file, added_by=…, at=…, where=…) — записать место файла версии (под блокировкой объектов
    вызывающего, в его транзакции): живая строка с тем же ключом обновляется; путь, который ведёт к файлу уже
    известного места этого отпечатка (жёсткая или символическая ссылка), нового места не даёт; файл изменился на
    месте — прежняя строка уходит (gone_at) и остаётся следом прежней версии, живая строка — новая.

  allowed(path, forbidden=…, side=…) — правило пути раздела 6.2 для пути, который прислал человек (браузер без
    приложения) или билет окна выбора: абсолютный; обычный файл или папка после перевода стороны; не внутри папок
    данных, состояния и настроек amemo; без частей, начинающихся с точки; у файла — документный тип, по первым байтам,
    где у типа есть подпись. Вернуть путь, который этот процесс открывает; иначе PathRefused с кодом отказа.

  online_only(file, st=…) — файл облачного диска есть только в сети («Не скачан», раздел 3): открыть его — начать
    скачивание, поэтому amemo его не читает, пока человек не нажал «Открыть».
  counts(path) — место, которое считается (раздел 6.7): не временная папка, не корзина, не папка amemo и не папка
    автобэкапа (in_backup).

Место доверяется только после сверки отпечатка: note зовут, когда отпечаток файла только что взят из его байтов.
Модуль ничего не пишет на диск."""
from __future__ import annotations

import hashlib
import os
import posixpath
import re
import subprocess
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Callable

import psycopg

from . import portable
from .ids import uuid7

HOSTS = ("win", "wsl", "posix")
_DRIVE = re.compile(r"([A-Za-z]):(?:/(.*))?", re.S)
_MNT = re.compile(r"/mnt/([A-Za-z])(?:/(.*))?", re.S)
_WSL_SHARE = re.compile(r"//(?:wsl\.localhost|wsl\$)/([^/]+)(?:/(.*))?", re.S | re.I)
_WSL_VALUE = re.compile(r"([^/:][^/]*?):(/.*)", re.S)
_WSL_ROOT = re.compile(r"\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)\\?", re.I)    # вывод wslpath -w /


# документные типы правила пути (раздел 6.2) и подписи их первых байтов; у rtf, odt и прочих zip — подпись zip
DOCUMENT_TYPES = frozenset({".pdf", ".djvu", ".epub", ".doc", ".docx", ".rtf", ".odt", ".xls", ".xlsx", ".xlsm",
                            ".ods", ".ppt", ".pptx", ".odp"})
# what a person picks in the system dialog may also be a text or a picture (6.2, rule 2); a pasted path may not
CHOSEN_TYPES = frozenset({".md", ".txt", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".webp", ".gif", ".bmp"})
_ZIP, _OLE = b"PK\x03\x04", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
SIGNATURES = {".pdf": (b"%PDF-",), ".djvu": (b"AT&TFORM",), ".rtf": (b"{\\rtf",),
              **{ext: (_ZIP,) for ext in (".epub", ".docx", ".odt", ".xlsx", ".xlsm", ".ods", ".pptx", ".odp")},
              **{ext: (_OLE,) for ext in (".doc", ".xls", ".ppt")}}


# attributes of a Windows file whose bytes a cloud drive keeps only online: FILE_ATTRIBUTE_OFFLINE,
# FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS; Linux and WSL have no such sign
_ONLINE_ONLY = 0x1000 | 0x40000 | 0x400000


class PathRefused(ValueError):
    """Путь не проходит правило раздела 6.2; code — код отказа службы."""

    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.code = code


class NoDistro(ValueError):
    """Путь внутри WSL, а имя дистрибутива этого процесса неизвестно: места не будет."""


@dataclass(frozen=True)
class Form:
    host: str
    value: str
    key: str


@dataclass(frozen=True)
class Place:
    id: uuid.UUID
    object_id: uuid.UUID
    n: int
    host: str
    value: str
    size: int | None
    mtime_ns: int | None
    digest: str


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def this_side() -> str:
    """Сторона этого процесса: win, wsl или posix."""
    if os.name == "nt":
        return "win"
    if os.environ.get("WSL_DISTRO_NAME"):
        return "wsl"
    try:
        with open("/proc/sys/kernel/osrelease", encoding="ascii", errors="replace") as f:
            return "wsl" if "microsoft" in f.read().lower() else "posix"
    except OSError:
        return "posix"


_ASKED: list[str | None] = []       # имя, которое дал wslpath, — один раз на процесс; в базе не хранится


def _ask_distro() -> str | None:
    """Имя дистрибутива от самой системы: wslpath -w / печатает \\\\wsl.localhost\\<имя>\\ (так его вывод
    показывает документация Microsoft, «WSL interop — Windows and Linux integration»). Не вышло — None."""
    try:
        out = subprocess.run(["wslpath", "-w", "/"], capture_output=True, text=True, timeout=5, check=True).stdout
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    got = _WSL_ROOT.fullmatch(out.strip())
    return got.group(1) if got else None


def this_distro() -> str | None:
    """Имя дистрибутива WSL этого процесса: WSL_DISTRO_NAME; без неё (юнит systemd, cron, sudo) — спросить систему
    один раз; не вышло — None, имя не выдумывается."""
    name = os.environ.get("WSL_DISTRO_NAME")
    if name:
        return name
    if not _ASKED:
        _ASKED.append(_ask_distro())
    return _ASKED[0]


def _win(path: str) -> Form:
    """Путь Windows (с любыми косыми) → вид win; путь в WSL через \\\\wsl.localhost\\… → вид wsl."""
    text = _nfc(path.replace("\\", "/"))
    # приставка длинного пути (portable.long_path: корень документов на Windows) — не часть места, как в portable.shown
    if text[:8].upper() == "//?/UNC/":
        text = "//" + text[8:]
    elif text.startswith(("//?/", "//./")):
        text = text[4:]
    share = _WSL_SHARE.fullmatch(text)
    if share:
        tail = posixpath.normpath("/" + (share.group(2) or ""))
        value = f"{share.group(1)}:{tail}"
        return Form("wsl", value, value)
    drive = _DRIVE.fullmatch(text)
    if drive:
        tail = posixpath.normpath("/" + (drive.group(2) or "")).lstrip("/")
        value = f"{drive.group(1).upper()}:/{tail}"
    elif text.startswith("//") and len(text) > 2:
        value = "//" + posixpath.normpath("/" + text[2:]).lstrip("/")
    else:
        raise ValueError(f"{path}: an absolute Windows path is required (C:\\… or \\\\server\\share\\…)")
    return Form("win", value, value.casefold())


def form(path: str | os.PathLike, *, side: str | None = None, distro: str | None = None) -> Form:
    """Вид места пути path, как его видит сторона side (по умолчанию — этот процесс); правила — в описании модуля.
    Путь должен быть от корня; иначе ValueError."""
    where = side or this_side()
    text = os.fspath(path)
    if not text or "\0" in text:
        raise ValueError("an empty path or a NUL character in it")
    if where == "win":
        return _win(text)
    if where not in HOSTS:
        raise ValueError(f"side {where!r}: one of {', '.join(HOSTS)}")
    if where == "wsl" and _DRIVE.fullmatch(text.replace("\\", "/")):
        # C:\… of a list or a paste made on Windows: the place of the disk, opened here as /mnt/c/… (read-9
        # files-import-3); a share (\\server\…) stays refused on this side
        return _win(text)
    if not text.startswith("/"):
        raise ValueError(f"{text}: an absolute path is required")
    text = posixpath.normpath(text)
    if text.startswith("//"):
        text = "/" + text.lstrip("/")
    if where == "wsl":
        mount = _MNT.fullmatch(text)
        if mount:
            return _win(f"{mount.group(1)}:/{mount.group(2) or ''}")
        name = distro or this_distro()
        if not name:
            raise NoDistro(f"{text}: the name of this WSL distribution is not known")
        value = f"{name}:{text}"
        return Form("wsl", value, value)
    return Form("posix", text, text)


def shown(host: str, value: str) -> str:
    """Путь места, каким его знает человек: D:\\Книги\\paper.pdf, /home/…, без имени дистрибутива WSL."""
    return value.replace("/", "\\") if host == "win" else value.partition(":")[2] if host == "wsl" else value


_DRIVE_REMOTE = 4                   # GetDriveTypeW: a drive letter mapped to a share of another machine


def _mapped(letter: str, side: str) -> bool:
    """The drive letter is mapped to a share: asked of this computer only (the mapping, the table of mounts)."""
    if side == "win":
        try:
            import ctypes
            return getattr(ctypes, "windll").kernel32.GetDriveTypeW(f"{letter}:\\") == _DRIVE_REMOTE
        except (AttributeError, OSError):
            return False
    if side == "wsl":
        try:
            with open("/proc/self/mounts", encoding="utf-8", errors="replace") as f:
                for line in f:
                    parts = line.split()
                    if len(parts) >= 3 and parts[1] == f"/mnt/{letter.lower()}":
                        source = parts[0].replace("\\134", "\\")
                        return source.startswith(("\\\\", "//")) or parts[2] in ("cifs", "smb3", "nfs", "nfs4")
        except OSError:
            return False
    return False


def network(where: Form, *, side: str | None = None) -> bool:
    """The place lies on another machine: a share (\\\\server\\share, //server/share, file://server/…) or a drive
    letter mapped to one. amemo opens such a path by itself never, only after the person points to it (literature
    9.4): a path named by a list is not even looked at (read-9 files-import-1). Nothing is asked over the network."""
    if where.host != "win":
        return False
    if where.value.startswith("//"):
        return True
    drive = _DRIVE.fullmatch(where.value)
    return drive is not None and _mapped(drive.group(1), side or this_side())


def path_of(host: str, value: str, *, side: str | None = None, distro: str | None = None) -> str | None:
    """Путь места, который открывает этот процесс (сторона side), или None."""
    where = side or this_side()
    if host == "win":
        if where == "win":           # длинный путь: файлы глубже 260 знаков открываются
            return os.fspath(portable.long_path(Path(value.replace("/", "\\"))))
        drive = _DRIVE.fullmatch(value)
        if where == "wsl" and drive:
            return f"/mnt/{drive.group(1).lower()}/{drive.group(2) or ''}".rstrip("/") or "/"
        return None
    if host == "wsl":
        got = _WSL_VALUE.fullmatch(value)
        if got is None:
            return None
        name, tail = got.groups()
        if where == "win":
            return f"\\\\wsl.localhost\\{name}" + tail.replace("/", "\\")
        own = distro or this_distro()
        if where == "wsl" and own and name == own:
            return tail
        return None
    if host == "posix":
        return value if where == "posix" else None
    return None


def same_file(a, b) -> bool:
    """a и b — один файл (os.path.samefile); путь не читается — False."""
    try:
        return os.path.samefile(a, b)
    except (OSError, ValueError):
        return False


def _sha256(file: Path, size: int | None) -> str | None:
    try:
        with open(file, "rb") as f:
            if size is not None and os.fstat(f.fileno()).st_size != size:
                return None
            return "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
    except OSError:
        return None


def _by_nfc(path: Path) -> Path | None:
    """Путь, найденный по частям: часть, которой нет как есть, — запись папки с тем же именем в NFC (как
    objects._locate в папке документов). Не нашлось — None."""
    parts = path.parts
    if not parts:
        return None
    current = Path(parts[0])
    for part in parts[1:]:
        step = current / part
        if not os.path.lexists(step):
            want = _nfc(part)
            try:
                step = next((c for c in current.iterdir() if _nfc(c.name) == want), None)
            except OSError:
                return None
            if step is None:
                return None
        current = step
    return current


def live(conn: psycopg.Connection, digest: str, *, among: list | None = None) -> list[Place]:
    """Живые места вида path у версий с этим отпечатком (among — только у этих объектов), сначала последние
    увиденные."""
    if conn.execute("SELECT to_regclass('object_place')").fetchone()[0] is None:     # база до 0070
        return []
    where, args = ("AND p.object_id = ANY(%s)", (digest, list(among))) if among is not None else ("", (digest,))
    rows = conn.execute(
        "SELECT p.id, p.object_id, p.n, p.host, p.value, p.size, p.mtime_ns, v.digest FROM object_place p "
        "JOIN object_version v ON v.object_id = p.object_id AND v.n = p.n WHERE v.digest = %s AND p.kind = 'path' "
        f"AND p.gone_at IS NULL {where} ORDER BY p.seen_at DESC NULLS LAST, p.added_at DESC, p.id", args).fetchall()
    return [Place(*row) for row in rows]


def online_only(file: Path, st: os.stat_result | None = None) -> bool:
    """The bytes of the file are only online: reading them makes the cloud drive download it. Only the attributes are
    looked at (os.stat), the file is not opened."""
    if st is None:
        try:
            st = os.stat(file)
        except (OSError, ValueError):
            return False
    return bool(getattr(st, "st_file_attributes", 0) & _ONLINE_ONLY)


def not_downloaded(place: Place) -> bool:
    """The file at this place is only online and, by its size, may be the recorded one. A file of another size is
    another file: downloading it brings nothing, the version is «Не найден» and can be looked for or pointed at."""
    path = path_of(place.host, place.value)
    if path is None:
        return False
    try:
        st = os.stat(path)
    except (OSError, ValueError):
        return False
    return online_only(Path(path), st) and place.size in (None, st.st_size)


def reach(place: Place, *, digest_of: Callable[[Path, int | None], str | None] | None = None,
          side: str | None = None, distro: str | None = None, online: bool = False) -> Path | None:
    """Файл места, если там лежат байты его версии: размер и время те же, что при записи места, — без чтения; иначе
    отпечаток заново (digest_of(файл, размер) — отпечаток или None). Места не достать или файл другой — None. Файл,
    который есть только в сети, ради отпечатка не читается: None; online — человек нажал «Открыть», читать можно."""
    path = path_of(place.host, place.value, side=side, distro=distro)
    if path is None:
        return None
    file = Path(path)
    try:
        st = file.stat()
    except FileNotFoundError:
        file = _by_nfc(file)            # имя на диске разложено, а значение места — в NFC
        if file is None:
            return None
        try:
            st = file.stat()
        except (OSError, ValueError):
            return None
    except (OSError, ValueError):
        return None
    if not file.is_file():
        return None
    if place.size is not None and place.mtime_ns is not None and (st.st_size, st.st_mtime_ns) == (place.size,
                                                                                                    place.mtime_ns):
        return file
    if not online and online_only(file, st):
        return None
    got = (digest_of or _sha256)(file, place.size)
    return file if got == place.digest else None


def note(conn: psycopg.Connection, object_id: uuid.UUID, n: int, file: Path, *, added_by: str | None,
         at: datetime, where: Form | None = None, st: os.stat_result | None = None) -> uuid.UUID | None:
    """Записать место файла file версии (object_id, n); вернуть id места (None — места нет: путь внутри WSL, а имя
    дистрибутива неизвестно; файл находится, как до lit-3, по пути документов). where — вид места (по умолчанию —
    form(file) этого процесса), st — os.stat файла в момент, когда взят его отпечаток (по умолчанию — сейчас).

    - живое место с тем же ключом есть: у его версии тот же отпечаток — оно остаётся за своим объектом, обновляются
      размер, время и «увидено»; отпечаток другой (файл изменился на месте) — у прежней строки ставится gone_at
      (она остаётся следом прежней версии: та не без пути и места, снимок её не требует), живая — новая строка;
    - путь — тот же файл, что у живого места этого отпечатка (os.path.samefile): нового места нет, то обновляется;
    - иначе — новое живое место.
    Время файла 0 или меньше (том без времён файлов) не пишется: такому месту не доверяется по размеру и времени."""
    if where is None:
        try:
            where = form(file)
        except NoDistro:
            return None
    if st is None:
        st = file.stat()
    size, mtime = st.st_size, (st.st_mtime_ns if st.st_mtime_ns > 0 else None)
    digest = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                          (object_id, n)).fetchone()[0]
    row = conn.execute("SELECT p.id, v.digest FROM object_place p LEFT JOIN object_version v ON v.object_id = "
                       "p.object_id AND v.n = p.n WHERE p.kind = 'path' AND p.key = %s AND p.gone_at IS NULL "
                       "FOR UPDATE OF p", (where.key,)).fetchone()
    if row is not None:
        if row[1] == digest:
            conn.execute("UPDATE object_place SET size = %s, mtime_ns = %s, seen_at = %s WHERE id = %s",
                         (size, mtime, at, row[0]))
            return row[0]
        # сначала UPDATE, потом INSERT: уникальный индекс object_place_live — только по живым строкам
        conn.execute("UPDATE object_place SET gone_at = %s WHERE id = %s", (at, row[0]))
        return _insert(conn, object_id, n, where, size, mtime, added_by, at)
    for place in live(conn, digest):
        other = path_of(place.host, place.value)
        if other is not None and same_file(other, file):
            conn.execute("UPDATE object_place SET size = %s, mtime_ns = %s, seen_at = %s WHERE id = %s",
                         (size, mtime, at, place.id))
            return place.id
    return _insert(conn, object_id, n, where, size, mtime, added_by, at)


def _insert(conn, object_id, n: int, where: Form, size: int, mtime: int | None, added_by: str | None,
            at: datetime) -> uuid.UUID:
    place_id = uuid7()
    conn.execute("INSERT INTO object_place (id, object_id, n, kind, host, value, key, size, mtime_ns, added_by, "
                 "added_at, seen_at) VALUES (%s, %s, %s, 'path', %s, %s, %s, %s, %s, %s, %s, %s)",
                 (place_id, object_id, n, where.host, where.value, where.key, size, mtime, added_by, at, at))
    return place_id


def note_zotero(conn: psycopg.Connection, object_id: uuid.UUID, n: int, library: str, attachment_key: str, *,
                at: datetime) -> uuid.UUID:
    """Место Zotero версии (object_id, n): вложение attachment_key библиотеки library («user», «group:<id>»), вид
    места zotero (литература 9.3, lit-34a). Пишется без чтения файла, когда md5 вложения от Zotero совпал с
    object_facts.md5 известного файла. Живое место с тем же ключом у другой версии уходит (gone_at): файл вложения
    сменился. Путь к файлу здесь не хранится: его каждый раз называет Zotero (lit-35)."""
    key = f"{library}/{attachment_key}"
    row = conn.execute("SELECT id, object_id, n FROM object_place WHERE kind = 'zotero' AND key = %s "
                       "AND gone_at IS NULL FOR UPDATE", (key,)).fetchone()
    if row is not None:
        if (row[1], row[2]) == (object_id, n):
            conn.execute("UPDATE object_place SET seen_at = %s WHERE id = %s", (at, row[0]))
            return row[0]
        conn.execute("UPDATE object_place SET gone_at = %s WHERE id = %s", (at, row[0]))
    place_id = uuid7()
    conn.execute("INSERT INTO object_place (id, object_id, n, kind, value, key, added_by, added_at, seen_at) "
                 "VALUES (%s, %s, %s, 'zotero', %s, %s, 'zotero', %s, %s)",
                 (place_id, object_id, n, key, key, at, at))
    return place_id


def _inside(path: Path, root: Path | None) -> bool:
    if root is None:
        return False
    try:
        return path.is_relative_to(Path(root).resolve())
    except (OSError, ValueError):
        return False


def document_type(file: Path) -> bool:
    """Файл документного типа: расширение из DOCUMENT_TYPES и первые байты его подписи. У файла, который есть только
    в сети, — по расширению: его байты не читаются."""
    ext = file.suffix.lower()
    if ext not in DOCUMENT_TYPES:
        return False
    if online_only(file):
        return True
    try:
        with open(file, "rb") as f:
            head = f.read(16)
    except OSError:
        return False
    return any(head.startswith(sig) for sig in SIGNATURES.get(ext, (b"",)))


def allowed(path: str, *, forbidden: tuple = (), side: str | None = None, distro: str | None = None,
            folder: bool = False, chosen: bool = False, online: bool = False) -> Path:
    """Путь, присланный человеком, по правилу раздела 6.2 → путь, который открывает этот процесс. forbidden — папки
    amemo (данные, состояние, настройки): ни путь, ни то, куда он ведёт, не внутри них. folder — папка допустима
    (её файлы проверяет вызывающий по document_type). Отказы (PathRefused.code): path_invalid — не абсолютный, пустой,
    с частью на точку или с другой стороны; path_not_found — нет такого файла или папки; path_not_document — файл не
    документного типа или папка там, где ждут файл; path_in_amemo — внутри папок amemo; not_downloaded — файл
    облачного диска есть только в сети (online — допустим: его открывает человек). chosen — файл выбран в системном
    окне (билет): допустимы и CHOSEN_TYPES."""
    if not isinstance(path, str) or not path.strip() or "\0" in path:
        raise PathRefused("a path is required", "path_invalid")
    text = path.strip()
    try:
        where = form(text, side=side, distro=distro)
    except (ValueError, NoDistro) as e:
        raise PathRefused(str(e), "path_invalid") from None
    parts = [part for part in re.split(r"[\\/]", where.value.split(":", 1)[-1] if where.host == "wsl" else where.value)
             if part]
    if any(part.startswith(".") for part in parts):
        raise PathRefused(f"{text}: a part of the path starts with a dot", "path_invalid")
    local = path_of(where.host, where.value, side=side, distro=distro)
    if local is None:
        raise PathRefused(f"{text}: this side cannot reach the path", "path_invalid")
    target = Path(local)
    try:
        real = target.resolve(strict=True)
    except (OSError, RuntimeError):
        # a name stored decomposed (й as и + U+0306) on a disk that keeps both forms apart: found by its NFC form
        found = _by_nfc(target)
        try:
            if found is None:
                raise OSError(text)
            target, real = found, found.resolve(strict=True)
        except (OSError, RuntimeError):
            raise PathRefused(f"{text}: no such file or folder", "path_not_found") from None
    if any(_inside(real, root) or _inside(target, root) for root in forbidden):
        raise PathRefused(f"{text}: a folder of amemo itself", "path_in_amemo")
    if real.is_dir():
        if not folder:
            raise PathRefused(f"{text}: a folder, a file is expected", "path_not_document")
        return target
    if not real.is_file():
        raise PathRefused(f"{text}: not a regular file", "path_not_found")
    if not online and online_only(real):
        raise PathRefused(f"{text}: the cloud drive keeps the file only online", "not_downloaded")
    if not document_type(real) and not (chosen and real.suffix.lower() in CHOSEN_TYPES):
        raise PathRefused(f"{text}: not a document (pdf, djvu, epub, doc, docx, rtf, odt, xls, xlsx, xlsm, ods, ppt, "
                          "pptx, odp)", "path_not_document")
    return target


def _temp_roots() -> tuple[Path, ...]:
    import tempfile
    roots = {Path(tempfile.gettempdir()), Path("/tmp"), Path("/var/tmp"), Path.home() / ".local" / "share" / "Trash"}
    for env in ("TEMP", "TMP", "LOCALAPPDATA"):
        value = os.environ.get(env)
        if value:
            roots.add(Path(value) / "Temp" if env == "LOCALAPPDATA" else Path(value))
    return tuple(roots)


TEMP_ROOTS: tuple[Path, ...] = _temp_roots()      # временные папки и корзины; тесты подменяют
AMEMO_ROOTS: list[Path] = []                       # папки amemo (данные, состояние): служба вписывает свои
DOCS_ROOTS: list[Path] = []                        # папка документов: считается всегда, где бы ни лежала
TRASH = frozenset({"$recycle.bin", ".trash", ".trashes"})
# своя папка автобэкапа (amemo/autobackup.py): amemo-<имя компьютера>-<8 hex>, этого компьютера или другого
_BACKUP = re.compile(r"(?:^|[\\/])amemo-[a-z0-9-]{1,24}-[0-9a-f]{8}(?=[\\/]|$)", re.I)


def in_backup(path) -> bool:
    """Путь ведёт в папку автобэкапа. Её files/ держат байты документов под именем sha256, а ротация их удаляет:
    местом документа они не бывают, даже внутри папки документов."""
    return _BACKUP.search(str(path)) is not None


def counts(path) -> bool:
    """Место считается: не в папке автобэкапа; файл в папке документов; иначе — не во временной папке, не в корзине
    (Trash, $Recycle.Bin) и не в папке amemo."""
    target = Path(path)
    try:
        real = target.resolve()
    except OSError:
        real = target
    if in_backup(real) or in_backup(target):
        return False
    if any(_inside(real, root) for root in DOCS_ROOTS):
        return True
    if any(part.lower() in TRASH for part in real.parts):
        return False
    return not any(_inside(real, root) or _inside(target, root) for root in (*TEMP_ROOTS, *AMEMO_ROOTS))


def counter() -> Callable[[str], bool]:
    """counts для счёта многих мест сразу: по записи пути, без взгляда на диск (ссылка на другую папку не видна).
    Удаление решает counts."""
    def under(roots) -> tuple[str, ...]:
        return tuple(os.path.normcase(str(root)).rstrip("\\/") + os.sep for root in roots)
    docs, away = under(DOCS_ROOTS), under((*TEMP_ROOTS, *AMEMO_ROOTS))

    def by_name(path: str) -> bool:
        if in_backup(path):
            return False
        text = os.path.normcase(path)
        if text.startswith(docs):
            return True
        return not text.startswith(away) and not TRASH.intersection(re.split(r"[\\/]", text.lower()))
    return by_name
