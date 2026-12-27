"""Перенос заметок из других программ (спецификация 2026-12-13-amemo-migration-obsidian-design).

Чтение источника отделено от записи в amemo. Источник (amemo/migrate/obsidian.py, notion.py, evernote.py —
спецификация 2026-12-14-amemo-migration-notion-evernote-design) читает свою выгрузку и отдаёт Source — заметки Note в одном виде, вложения Attachment, ссылки в никуда, то, что не переносится,
и предупреждения. Запись (amemo/migrate/writer.py) одна для всех источников: просмотр без записи в базу, новый
кристалл, атомы, связи, файлы, отчёт. Фоновые запуски службы — amemo/migrate/runs.py.

Папка источника — недоверенный ввод: walk не идёт по символическим ссылкам (ни на файлы, ни на папки — они
пропускаются с предупреждением, так из выбранной папки не выйти), служебные папки (.obsidian, .trash, .git и прочие
с точкой) пропускаются, а число файлов и их общий размер ограничены теми же пределами, что распаковка архива
(bundle.MAX_MEMBERS, bundle.MAX_UNPACKED). Файл читается с O_NOFOLLOW: подменённый ссылкой после обхода не
прочитается.

Notion и Evernote пишут на диск рабочую папку work (её даёт вызывающий: папка загрузки, служебная загрузка или
временная папка CLI): части выгрузки Notion (unpack_parts) и ресурсы Evernote. Пользовательскую папку источники не
меняют.
"""
from __future__ import annotations

import hashlib
import os
import stat
import unicodedata
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from .. import bundle

SKIP_DIRS = frozenset({".obsidian", ".trash", ".git"})


class MigrationError(ValueError):
    """Источник не читается или вызов неверен. code: invalid (не выгрузка или повреждена), path (путь не полный),
    no_folder (нет такой папки), empty (нет заметок), not_found (нет файла), too_large (сверх пределов распаковки)."""

    def __init__(self, message: str, *, code: str = "invalid"):
        super().__init__(message)
        self.code = code


@dataclass
class Link:
    """Ссылка заметки на другую: target — путь заметки-цели в источнике (None — ссылка в никуда), text — как она
    записана, label — подпись, at — место в тексте (смещение в теле)."""
    target: str | None
    text: str
    label: str | None = None
    at: int = 0


@dataclass
class Attachment:
    """Вложенный файл источника: путь в источнике, размер, файл на диске."""
    path: str
    size: int
    file: Path


@dataclass
class Note:
    """Заметка источника в общем виде (таблица «Общее устройство импортёров» спецификации)."""
    path: str                               # путь в источнике, устойчивый между запусками
    title: str
    body: str                               # текст в Markdown, как в источнике
    tags: list[str] = field(default_factory=list)
    aliases: list[str] = field(default_factory=list)
    links: list[Link] = field(default_factory=list)
    attachments: list[str] = field(default_factory=list)     # пути вложений источника, в порядке появления
    created: str | None = None
    updated: str | None = None
    hash: str = ""                          # sha256:<hex> исходного текста — по нему повторный перенос её пропускает
    folder: str | None = None               # папка в источнике (путь без имени файла)
    kind: str | None = None                 # вид атома из шапки (kind), иначе note
    summary: str | None = None              # «простыми словами» из шапки (summary, description)
    amemo_id: str | None = None             # заметка, выгруженная из amemo: та же запись
    header_tags: list[str] | None = None    # теги шапки (без #тегов текста); None — источник их не различает
    cut: str | None = None                  # выгрузка amemo обрезана: marker — по метке, heading — по заголовку
    tail: str = ""                          # cut == heading: отрезанная часть; новая запись получает её обратно
    tail_links: list[Link] = field(default_factory=list)    # ссылки, вложения и теги этой части — тоже только
    tail_attachments: list[str] = field(default_factory=list)   # новой записи (у записи они уже свои)
    tail_tags: list[str] = field(default_factory=list)
    description: str | None = None          # второй текст выгруженной записи: «Решили» отклонения (notes_md.parse)
    origin: dict[str, str] = field(default_factory=dict)    # ещё поля происхождения: import_url, import_author


@dataclass
class Source:
    """Что источник отдал записи: заметки, вложения, ссылки в никуда (путь заметки, как записана), неиспользуемые
    вложения, то, что не переносится (вид → число файлов или вхождений), предупреждения и предлагаемое имя кристалла.
    in_place — источник прочитан из своей папки на этом компьютере: документы остаются в ней (writer.stays)."""
    kind: str                               # obsidian, notion, evernote
    name: str
    notes: list[Note] = field(default_factory=list)
    attachments: list[Attachment] = field(default_factory=list)
    dangling: list[tuple[str, str]] = field(default_factory=list)
    unused: list[str] = field(default_factory=list)          # вложения, на которые не ссылается ни одна заметка
    unsupported: dict[str, int] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    in_place: bool = False


def _nfc(text):
    return unicodedata.normalize("NFC", text) if isinstance(text, str) else text


def nfc(source: Source) -> Source:
    """Пути источника — в NFC: имена файлов на диске бывают разложенными (macOS, «й», «ё»), а записи хранят пути в
    NFC (canon), и повторный перенос иначе не находил бы ни одной такой заметки. Пути заметок, цели ссылок, пути
    вложений, ссылки в никуда и неиспользуемые файлы; сами файлы читаются по своим именам на диске."""
    for note in source.notes:
        note.path = _nfc(note.path)
        note.folder = _nfc(note.folder)
        note.attachments = [_nfc(a) for a in note.attachments]
        note.tail_attachments = [_nfc(a) for a in note.tail_attachments]
        for link in [*note.links, *note.tail_links]:
            link.target = _nfc(link.target)
    for item in source.attachments:
        item.path = _nfc(item.path)
    source.dangling = [(_nfc(p), t) for p, t in source.dangling]
    source.unused = [_nfc(p) for p in source.unused]
    return source


def walk(root: Path) -> tuple[list[tuple[str, Path, int]], list[str], dict[str, int]]:
    """Обычные файлы папки root: (путь от корня POSIX, файл, размер) по порядку путей. Символические ссылки не
    читаются — их пути в предупреждениях; файлы служебных папок не читаются — их число по имени папки (вторая
    часть ответа — предупреждения, третья — {.obsidian: n}). Сверх пределов распаковки — MigrationError
    too_large."""
    root = Path(root)
    files: list[tuple[str, Path, int]] = []
    warnings: list[str] = []
    hidden: dict[str, int] = {}
    total = 0
    for top, dirs, names in os.walk(root, followlinks=False):
        here = Path(top)
        rel_top = here.relative_to(root)
        keep = []
        for d in sorted(dirs):
            entry = here / d
            rel = (rel_top / d).as_posix()
            if entry.is_symlink():
                warnings.append(f"{rel}: a symbolic link — skipped")
            elif d.startswith("."):
                hidden[d] = hidden.get(d, 0) + sum(len(n) for _, _, n in os.walk(entry, followlinks=False))
            else:
                keep.append(d)
        dirs[:] = keep
        for name in sorted(names):
            entry = here / name
            rel = (rel_top / name).as_posix()
            try:
                info = entry.lstat()
            except OSError:
                continue
            if stat.S_ISLNK(info.st_mode):
                warnings.append(f"{rel}: a symbolic link — skipped")
                continue
            if not stat.S_ISREG(info.st_mode) or name.startswith("."):
                continue
            files.append((rel, entry, info.st_size))
            total += info.st_size
            if len(files) > bundle.MAX_MEMBERS:
                raise MigrationError(f"{root.name}: more than {bundle.MAX_MEMBERS} files — over the limit",
                                     code="too_large")
            if total > bundle.MAX_UNPACKED:
                raise MigrationError(f"{root.name}: the files are over the limit of {bundle.MAX_UNPACKED} bytes",
                                     code="too_large")
    files.sort(key=lambda f: f[0])
    return files, warnings, hidden


def read_bytes(file: Path) -> bytes:
    """Содержимое обычного файла, не переходя по символической ссылке (O_NOFOLLOW, где он есть)."""
    fd = os.open(file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0))
    with os.fdopen(fd, "rb") as f:
        return f.read()


def digest(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def folder_root(path) -> Path:
    """Папка источника по пути с этой машины: абсолютный путь к существующей папке; иначе MigrationError."""
    if not isinstance(path, str) or not path.strip() or "\x00" in path:
        raise MigrationError("path: the absolute path of a folder is required", code="path")
    root = Path(path.strip()).expanduser()
    if not root.is_absolute():
        raise MigrationError(f"{path}: an absolute path is required", code="path")
    if not root.exists():
        raise MigrationError(f"{path}: no such folder", code="no_folder")
    if not root.is_dir():
        raise MigrationError(f"{path}: not a folder", code="no_folder")
    return root.resolve()


def unpacked_root(root: Path) -> tuple[Path, str | None]:
    """Корень распакованного архива хранилища: архив с одной папкой наверху и без файлов рядом — эта папка (и её
    имя как предлагаемое имя кристалла), иначе сам корень и None."""
    root = Path(root)
    entries = [e for e in root.iterdir() if not e.name.startswith(".") and e.name != "__MACOSX"]   # Finder's zip
    if len(entries) == 1 and entries[0].is_dir() and not entries[0].is_symlink():
        return entries[0], entries[0].name
    return root, None


def posix_parent(path: str) -> str | None:
    parent = PurePosixPath(path).parent.as_posix()
    return None if parent == "." else parent


def unpack_parts(zips: list[Path], dest: Path) -> None:
    """Архивы-части одной выгрузки (Notion по частям: Export-…-Part-N.zip) → одна папка dest, деревья частей
    сливаются. Каждая часть проверяется, как архив подборки (bundle._check_zip: имена без «..» и абсолютных путей,
    без символических ссылок, сжатие не больше MAX_RATIO), а пределы bundle.MAX_MEMBERS и bundle.MAX_UNPACKED — на
    все части вместе, до записи первого байта. Архивы внутри частей не раскрываются. Отказ — MigrationError."""
    opened: list[zipfile.ZipFile] = []
    try:
        members = total = 0
        for path in zips:
            try:
                z = zipfile.ZipFile(path)
            except (OSError, zipfile.BadZipFile) as e:
                raise MigrationError(f"{Path(path).name}: not readable as zip: {e}") from None
            opened.append(z)
            infos = z.infolist()
            try:
                bundle._check_zip(Path(path), infos)
            except bundle.BundleError as e:
                raise MigrationError(str(e), code="too_large" if "limit" in str(e) else "invalid") from None
            members += len(infos)
            total += sum(i.file_size for i in infos)
            if members > bundle.MAX_MEMBERS:
                raise MigrationError(f"the parts have more than {bundle.MAX_MEMBERS} files — over the limit",
                                     code="too_large")
            if total > bundle.MAX_UNPACKED:
                raise MigrationError(f"the parts are over the limit of {bundle.MAX_UNPACKED} bytes unpacked",
                                     code="too_large")
        Path(dest).mkdir(parents=True, exist_ok=True)
        for z in opened:
            try:
                z.extractall(dest)
            except (OSError, zipfile.BadZipFile) as e:
                raise MigrationError(f"{z.filename}: not readable as zip: {e}") from None
    finally:
        for z in opened:
            z.close()
