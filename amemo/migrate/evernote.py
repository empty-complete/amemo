"""Источник Evernote: файлы .enex → Source (спецификация 2026-12-14-amemo-migration-notion-evernote-design).

Файл .enex — один блокнот; имя файла без .enex — имя блокнота и папка верхнего уровня. Заметка <note>: <title>,
<content> (ENML → Markdown, amemo/migrate/enml.py), <created>, <updated> (yyyymmddThhmmssZ → ISO 8601), <tag>,
<note-attributes> (source-url и author — в происхождение записи, reminder-* — считаются как непереносимые) и
<resource>: <data encoding="base64">, <mime>, <resource-attributes><file-name>. Ресурс декодируется потоком в
рабочую папку work под именем MD5 своих байтов; <en-media hash> находит его по MD5. Ресурс без <en-media> всё равно
привязывается к своей заметке и перечисляется в отчёте как неиспользуемый.

Ссылки evernote:///view/… названия цели не содержат, а guid заметки в выгрузке нет: ссылка становится связью, только
если её текст равен названию ровно одной заметки выгрузки (без учёта регистра); иначе остаётся текстом и считается
ссылкой в никуда. <en-crypt> не переносится (пометка в тексте, счёт encrypted).

Путь заметки (import_path) — «Блокнот/<created> Название»; совпавший — с « (2)», « (3)» по порядку в файле и с
предупреждением. Хэш — sha256 названия, ENML, тегов, дат, атрибутов и MD5 ресурсов.

Недоверенный ввод: XML читается потоком pyexpat без загрузки DTD и внешних сущностей, любое объявление сущности
(<!ENTITY …>) — отказ (нет XXE и раскрытия сущностей). Пределы: файлы и ресурсы в сумме — bundle.MAX_UNPACKED байт,
заметок и ресурсов — bundle.MAX_MEMBERS; ENML заметки больше MAX_CONTENT и ресурс больше MAX_RESOURCE не читаются
(предупреждение), base64 с ошибкой — тоже."""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import mimetypes
import os
import re
import unicodedata
import uuid
from pathlib import Path, PurePosixPath
from xml.parsers import expat

from .. import bundle, notes_md
from . import Attachment, Link, MigrationError, Note, Source, digest, nfc, walk
from . import enml

KIND = "evernote"
MAX_CONTENT = 32 << 20              # знаков ENML одной заметки
MAX_RESOURCE = 256 << 20            # байт одного ресурса после base64
MAX_FIELD = 64 << 10                # знаков в названии, теге, атрибуте
CHUNK = 1 << 20
UNTITLED = "Без названия"
MISSING_MEDIA = "[вложение не найдено]"
REMINDERS = ("reminder-time", "reminder-order", "reminder-done-time")
_DATE = re.compile(r"^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$")
_FIELDS = {"title", "created", "updated", "tag", "mime", "file-name"}


def _key(text: str) -> str:
    return unicodedata.normalize("NFC", text).strip().casefold()


def iso(value: str | None) -> str | None:
    """20240115T093000Z → 2024-01-15T09:30:00Z; иное — как записано (не длиннее 64 знаков)."""
    if not value or not value.strip():
        return None
    m = _DATE.match(value.strip())
    return f"{m[1]}-{m[2]}-{m[3]}T{m[4]}:{m[5]}:{m[6]}Z" if m else value.strip()[:64]


class _Base64:
    """Ресурс: base64 декодируется кусками во временный файл рабочей папки, затем файл получает имя MD5."""

    def __init__(self, work: Path):
        self.work = work
        self.part = work / f".part-{uuid.uuid4().hex}"
        self.file = open(self.part, "wb")
        self.md5 = hashlib.md5()
        self.carry = ""
        self.size = 0
        self.problem: str | None = None

    def feed(self, text: str) -> None:
        if self.problem:
            return
        data = self.carry + re.sub(r"\s+", "", text)
        whole = len(data) // 4 * 4
        chunk, self.carry = data[:whole], data[whole:]
        if not chunk:
            return
        try:
            raw = base64.b64decode(chunk, validate=True)
        except (binascii.Error, ValueError):
            self.problem = "the base64 data is broken"
            return
        self.size += len(raw)
        if self.size > MAX_RESOURCE:
            self.problem = f"over the limit of {MAX_RESOURCE} bytes"
            return
        self.md5.update(raw)
        self.file.write(raw)

    def close(self) -> tuple[str, int, Path] | str:
        """(md5, размер, файл) или причина, почему ресурс не прочитан."""
        self.file.close()
        if self.carry and not self.problem:
            self.problem = "the base64 data is cut short"
        if self.problem:
            self.part.unlink(missing_ok=True)
            return self.problem
        md5 = self.md5.hexdigest()
        target = self.work / md5
        if target.exists():
            self.part.unlink()
        else:
            os.replace(self.part, target)
        return md5, self.size, target


class _Reader:
    """Потоковый разбор одного .enex: заметки как словари (title, content, tags, attrs, resources, …)."""

    def __init__(self, name: str, work: Path, totals: dict):
        self.name, self.work, self.totals = name, work, totals
        self.stack: list[str] = []
        self.notes: list[dict] = []
        self.warnings: list[str] = []
        self.note: dict | None = None
        self.res: dict | None = None
        self.data: _Base64 | None = None
        self.text: list[str] = []
        self.size = 0

    def _forbid(self, *args) -> None:
        raise MigrationError(f"{self.name}: an entity declaration in XML is not allowed")

    def parser(self):
        p = expat.ParserCreate()
        p.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)       # DTD снаружи не читается
        p.EntityDeclHandler = self._forbid
        p.UnparsedEntityDeclHandler = self._forbid
        p.ExternalEntityRefHandler = self._forbid
        p.StartElementHandler = self.start
        p.EndElementHandler = self.end
        p.CharacterDataHandler = self.chars
        p.buffer_text = True
        return p

    def start(self, name: str, attrs: dict) -> None:
        if not self.stack and name != "en-export":
            raise MigrationError(f"{self.name}: not an Evernote export (the root is <{name}>, <en-export> is expected)")
        self.stack.append(name)
        if name == "note" and len(self.stack) == 2:
            self.note = {"title": "", "content": [], "size": 0, "too_big": False, "tags": [], "attrs": {},
                         "resources": [], "created": None, "updated": None}
        elif name == "resource" and self.note is not None:
            self.res = {"mime": "", "file-name": None, "md5": None, "size": 0, "file": None}
        elif name == "data" and self.res is not None and self.stack[-2] == "resource":
            self.data = _Base64(self.work)
        self.text = []
        self.size = 0

    def chars(self, data: str) -> None:
        if self.data is not None:
            self.data.feed(data)
        elif self.note is not None and self.stack[-1] == "content":
            if self.note["too_big"]:
                return
            self.note["size"] += len(data)
            if self.note["size"] > MAX_CONTENT:
                self.note["too_big"] = True
                self.note["content"] = []
            else:
                self.note["content"].append(data)
        elif self.size < MAX_FIELD:
            self.text.append(data)
            self.size += len(data)

    def end(self, name: str) -> None:
        self.stack.pop()
        parent = self.stack[-1] if self.stack else ""
        value = "".join(self.text).strip()[:MAX_FIELD]
        self.text = []
        note, res = self.note, self.res
        if name == "data" and self.data is not None:
            got = self.data.close()
            self.data = None
            if isinstance(got, str):
                self.warnings.append(f"{self.name}: a resource of «{note['title']}» is not read: {got}")
            else:
                res["md5"], res["size"], res["file"] = got
                self.totals["bytes"] += res["size"]
                if self.totals["bytes"] > bundle.MAX_UNPACKED:
                    raise MigrationError(f"the resources are over the limit of {bundle.MAX_UNPACKED} bytes",
                                         code="too_large")
        elif name == "resource" and res is not None:
            if res["md5"]:
                note["resources"].append(res)
                self.totals["members"] += 1
            self.res = None
        elif name == "note" and note is not None and not self.stack[1:]:
            if note["too_big"]:
                self.warnings.append(f"{self.name}: «{note['title']}» is over {MAX_CONTENT} characters — not read")
            else:
                self.notes.append(note)
                self.totals["members"] += 1
            self.note = None
        elif note is not None and res is None:
            if parent == "note" and name in ("title", "created", "updated"):
                note[name] = value
            elif parent == "note" and name == "tag" and value:
                note["tags"].append(value)
            elif parent == "note-attributes" and value:
                note["attrs"][name] = value
        elif res is not None:
            if name == "mime" and parent == "resource":
                res["mime"] = value
            elif name == "file-name" and parent == "resource-attributes":
                res["file-name"] = value
        if self.totals["members"] > bundle.MAX_MEMBERS:
            raise MigrationError(f"more than {bundle.MAX_MEMBERS} notes and resources — over the limit",
                                 code="too_large")

    def read(self, file: Path) -> None:
        p = self.parser()
        fd = os.open(file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0))
        try:
            with os.fdopen(fd, "rb") as f:
                while chunk := f.read(CHUNK):
                    p.Parse(chunk, False)
                p.Parse(b"", True)
        except expat.ExpatError as e:
            raise MigrationError(f"{self.name}: not a readable Evernote export: {e}") from None
        finally:
            if self.data is not None:
                self.data.close()


def _files(paths: list[Path]) -> list[Path]:
    """Файлы .enex: сами файлы и .enex внутри папок (обход как у Obsidian — без ссылок, в пределах)."""
    out: list[Path] = []
    total = 0
    for path in paths:
        path = Path(path)
        if path.is_dir():
            found, _, _ = walk(path)
            for rel, file, size in found:
                if rel.lower().endswith(".enex"):
                    out.append(file)
                    total += size
        elif path.is_file() and not path.is_symlink():
            out.append(path)
            total += path.stat().st_size
        else:
            raise MigrationError(f"{path}: no such file", code="not_found")
        if total > bundle.MAX_UNPACKED:
            raise MigrationError(f"the .enex files are over the limit of {bundle.MAX_UNPACKED} bytes",
                                 code="too_large")
    if not out:
        raise MigrationError("no Evernote notebooks (.enex) are given")
    return out


def _resource_name(res: dict, taken: set[str]) -> str:
    name = PurePosixPath((res["file-name"] or "").replace("\\", "/")).name.strip()
    if not name or name in (".", ".."):
        ext = mimetypes.guess_extension(res["mime"] or "") or ""
        name = res["md5"][:12] + ext
    if name in taken:
        name = f"{res['md5'][:8]}-{name}"
    taken.add(name)
    return name


def _hash(raw: dict, content: str) -> str:
    data = json.dumps([raw["title"], content, raw["tags"], raw["created"], raw["updated"], raw["attrs"],
                       sorted(r["md5"] for r in raw["resources"])], ensure_ascii=False, sort_keys=True)
    return digest(data.encode("utf-8"))


def read(paths: list[Path], work: Path, *, name: str | None = None) -> Source:
    """Блокноты .enex (файлы или папки с ними) → Source; ресурсы — в рабочую папку work."""
    files = _files(paths)
    work = Path(work)
    work.mkdir(parents=True, exist_ok=True)
    totals = {"bytes": 0, "members": 0}
    books: list[tuple[str, list[dict]]] = []
    warnings: list[str] = []
    seen_books: dict[str, int] = {}
    for file in files:
        base = notes_md._safe(Path(file).stem, "Evernote")
        n = seen_books.get(_key(base), 0)
        seen_books[_key(base)] = n + 1
        book = base if not n else f"{base} ({n + 1})"
        if n:
            warnings.append(f"{Path(file).name}: a second notebook named «{base}» — read as «{book}»")
        reader = _Reader(Path(file).name, work, totals)
        reader.read(file)
        warnings += reader.warnings
        books.append((book, reader.notes))
    if len(books) == 1 and books[0][1]:
        proposed = books[0][0]
    else:
        proposed = "Evernote"
    source = Source(KIND, name or proposed, warnings=warnings)

    # пути заметок и названия для ссылок
    paths_of: list[tuple[str, str, dict]] = []
    used_paths: dict[str, int] = {}
    titles: dict[str, list[str]] = {}
    for book, notes in books:
        for raw in notes:
            title = re.sub(r"\s+", " ", raw["title"]).strip() or UNTITLED
            created = raw["created"] or "-"
            path = f"{book}/{created} {title}"
            if (n := used_paths.get(path, 0)):
                source.warnings.append(f"{path}: another note of the notebook has the same created time and title "
                                       f"— matched as «{path} ({n + 1})» by its order in the file")
                used_paths[path] = n + 1
                path = f"{path} ({n + 1})"
            else:
                used_paths[path] = 1
            paths_of.append((path, title, raw))
            titles.setdefault(_key(title), []).append(path)
    title_of = {p: t for p, t, _ in paths_of}

    for path, title, raw in paths_of:
        content = "".join(raw["content"])
        by_md5 = {r["md5"]: r for r in raw["resources"]}
        names: dict[str, str] = {}
        taken: set[str] = set()
        for r in raw["resources"]:
            if r["md5"] not in names:
                names[r["md5"]] = _resource_name(r, taken)
        used: set[str] = set()
        links: list[Link] = []

        def media(attrs: dict, by_md5=by_md5, names=names, used=used) -> str:
            h = attrs.get("hash", "").strip().lower()
            if h not in by_md5:
                source.unsupported["missing_media"] = source.unsupported.get("missing_media", 0) + 1
                return MISSING_MEDIA
            used.add(h)
            shown = names[h]
            image = (by_md5[h]["mime"] or attrs.get("type", "")).startswith("image/")
            return f"{'!' if image else ''}[{shown}](<{shown}>)"

        def link(href: str, text: str, path=path, links=links) -> str:
            if not re.match(r"^evernote:", href, re.I):
                return enml._plain_link(href, text)
            found = titles.get(_key(text), []) if text.strip() else []
            if len(found) == 1:
                target = found[0]
                links.append(Link(target, f"[{text}]({href})", None, len(links)))
                return f"[[{title_of[target]}]]"
            written = f"[{text}]({href})" if text else href
            source.dangling.append((path, written))
            links.append(Link(None, written, text or None, len(links)))
            return written

        hooks = enml.Hooks(media=media, link=link, counts=source.unsupported)
        body = enml.to_markdown(content, hooks)
        attachments = []
        for md5, shown in names.items():
            res = by_md5[md5]
            apath = f"{path}/{shown}"
            source.attachments.append(Attachment(apath, res["size"], res["file"]))
            attachments.append(apath)
            if md5 not in used:
                source.unused.append(apath)
        if any(raw["attrs"].get(k) for k in REMINDERS):
            source.unsupported["reminder"] = source.unsupported.get("reminder", 0) + 1
        origin = {}
        if raw["attrs"].get("source-url"):
            origin["import_url"] = raw["attrs"]["source-url"]
        if raw["attrs"].get("author"):
            origin["import_author"] = raw["attrs"]["author"]
        source.notes.append(Note(
            path=path, title=title, body=body, tags=notes_md._tags(raw["tags"]), links=links,
            attachments=attachments, created=iso(raw["created"]), updated=iso(raw["updated"]),
            hash=_hash(raw, content), folder=path.split("/", 1)[0], origin=origin))
    if not source.notes:
        raise MigrationError("no notes in the Evernote export", code="empty")
    return nfc(source)
