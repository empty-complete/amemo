"""Источник Obsidian: папка хранилища → Source (amemo/migrate/__init__.py).

Заметка — файл .md (шапка и название — notes_md.parse: title, первый заголовок # или имя файла). Ссылки:
[[Заметка]], [[Заметка|подпись]], [[Заметка#Раздел]] (и [[Заметка#^блок]]) и ссылки Markdown
[подпись](Папка/Заметка.md#Раздел) — путь от заметки или от корня хранилища, с .md или без, %-кодировка
раскрывается; адреса со схемой (https:, mailto:) — не заметки. ![[файл]], ![подпись](файл) и [подпись](файл) —
вложения; ![[Заметка]] — тоже ссылка. Цель ищется как в Obsidian, без учёта регистра: по пути, по имени файла без
расширения, по псевдониму (aliases); при нескольких совпадениях — ближайшая к заметке по пути (общая папка
длиннее, затем путь короче). Теги — из шапки (tags, tag) и #теги в тексте; псевдонимы — aliases, alias.

Код не читается: в блоках ``` и ~~~ и во `встроенном коде` нет ни ссылок, ни тегов. Тег — # в начале строки или
после пробела, затем буквы, цифры, «_», «-», «/» и хотя бы один знак не цифра: «# Заголовок» — заголовок, а
адрес https://x.org/#якорь — не тег (перед # нет пробела); [[#Раздел]] и ссылки Markdown для тегов не читаются.

Не переносится и считается: холсты .canvas, файлы .base, запросы Dataview (блоки ```dataview / dataviewjs),
шаблоны Templater (<% … %>), ссылки на блоки (^id в конце строки и [[…#^id]]), настройки и данные плагинов
(файлы .obsidian). Даты — created и updated из шапки (также date и modified), как они там записаны: файловые
даты при распаковке архива теряются, а системные даты amemo не подделываются."""
from __future__ import annotations

import re
import unicodedata
from datetime import date, datetime
from pathlib import Path, PurePosixPath
from urllib.parse import unquote

from .. import notes_md
from . import Attachment, Link, MigrationError, Note, Source, digest, nfc, posix_parent, read_bytes, walk

KIND = "obsidian"
UNSUPPORTED_FILES = {".canvas": "canvas", ".base": "base"}
# a ``` line with another ` on it is inline code, not a fence; a closing fence may be longer than the opening one
_FENCE = re.compile(r"^[ \t]{0,3}(`{3,}(?=[^`\n]*$)|~{3,})[ \t]*([\w-]*)[^\n]*\n.*?(?:^[ \t]{0,3}\1[`~]*[ \t]*$|\Z)",
                    re.M | re.S)
_INLINE_CODE = re.compile(r"(`+)(?!`).+?(?<!`)\1", re.S)
_WIKI = re.compile(r"(!?)\[\[([^\[\]\n]+?)\]\]")
_MD_EMBED = re.compile(r"!\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+\"[^\"\n]*\")?\s*\)")
# [подпись](Папка/Заметка.md#Раздел) — ссылка Markdown (настройка Obsidian «ссылки Markdown» вместо [[ ]])
_MD_NOTE = re.compile(r"(?<![!\]])\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+\"[^\"\n]*\")?\s*\)")
_MD_LINK = re.compile(r"\[[^\]\n]*\]\([^)\n]*\)")
_URL = re.compile(r"\b[a-z][a-z0-9+.-]*://\S+", re.I)
_TAG = re.compile(r"(?:(?<=\s)|^)#([\w/-]+)", re.M)
_BLOCK = re.compile(r"\s\^[A-Za-z0-9-]+[ \t]*$", re.M)
_TEMPLATER = re.compile(r"<%.*?%>", re.S)
_SCHEME = re.compile(r"^[a-z][a-z0-9+.-]*:", re.I)


def _key(text: str) -> str:
    return unicodedata.normalize("NFC", text).strip().casefold()


def _blank(text: str, pattern: re.Pattern) -> str:
    """Текст, где совпадения pattern заменены пробелами той же длины: места в тексте не сдвигаются."""
    return pattern.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), text)


def _strings(value) -> list[str]:
    items = value if isinstance(value, list) else [value] if isinstance(value, str) else []
    out = []
    for item in items:
        text = str(item).strip() if isinstance(item, (str, int, float)) else ""
        if text and text not in out:
            out.append(text)
    return out


def _date(value) -> str | None:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, str) and value.strip():
        return value.strip()[:64]
    return None


def inline_tags(text: str) -> list[str]:
    """#теги текста вне кода, ссылок и адресов, в порядке появления; «# Заголовок» — не тег."""
    text = blanked(text)
    out = []
    for m in _TAG.finditer(text):
        tag = m.group(1).strip("/")
        if tag and not tag.replace("/", "").replace("-", "").replace("_", "").isdigit() and tag not in out:
            out.append(tag)
    return out


def blanked(text: str) -> str:
    """Текст той же длины, где блоки и встроенный код, [[…]], ссылки Markdown и адреса заменены пробелами: в нём
    ищутся #теги (inline_tags, amemo/tags.py)."""
    text = _blank(_blank(text, _FENCE), _INLINE_CODE)
    for pattern in (_WIKI, _MD_LINK, _URL):
        text = _blank(text, pattern)
    return text


def code_free(text: str) -> str:
    """Текст без блоков и встроенного кода (заменены пробелами): в нём ищутся ссылки и вложения."""
    return _blank(_blank(text, _FENCE), _INLINE_CODE)


class _Index:
    """Пути заметок и вложений хранилища для поиска цели ссылки, как в Obsidian."""

    def __init__(self, notes: dict[str, dict], files: list[str]):
        self.by_path: dict[str, str] = {}
        self.by_name: dict[str, list[str]] = {}
        self.by_alias: dict[str, list[str]] = {}
        for path, note in notes.items():
            self.by_path[_key(path[:-3])] = path
            self.by_name.setdefault(_key(PurePosixPath(path).stem), []).append(path)
            for alias in note["aliases"]:
                self.by_alias.setdefault(_key(alias), []).append(path)
        self.file_path = {_key(p): p for p in files}
        self.file_name: dict[str, list[str]] = {}
        for p in files:
            self.file_name.setdefault(_key(PurePosixPath(p).name), []).append(p)

    @staticmethod
    def _closest(found: list[str], here: str) -> str | None:
        if not found:
            return None
        folder = PurePosixPath(here).parent.parts

        def rank(path: str):
            parts = PurePosixPath(path).parent.parts
            common = 0
            for a, b in zip(folder, parts):
                if a != b:
                    break
                common += 1
            return -common, len(path), path
        return min(found, key=rank)

    @staticmethod
    def _relative(here: str, target: str) -> str | None:
        """Путь цели от папки заметки (../x, ./x); выше корня хранилища — None."""
        parts: list[str] = list(PurePosixPath(here).parent.parts)
        for part in PurePosixPath(target).parts:
            if part == "..":
                if not parts:
                    return None
                parts.pop()
            elif part != ".":
                parts.append(part)
        return "/".join(parts)

    def note(self, target: str, here: str) -> str | None:
        name = target[:-3] if target.lower().endswith(".md") else target
        if "/" in name:
            found = self.by_path.get(_key(name.lstrip("/")))
            if found is None and (rel := self._relative(here, name)) is not None:
                found = self.by_path.get(_key(rel))
            return found
        return self._closest(self.by_name.get(_key(name), []), here) or \
            self._closest(self.by_alias.get(_key(name), []), here)

    def file(self, target: str, here: str) -> str | None:
        if "/" in target:
            found = self.file_path.get(_key(target.lstrip("/")))
            if found is None and (rel := self._relative(here, target)) is not None:
                found = self.file_path.get(_key(rel))
            return found
        return self._closest(self.file_name.get(_key(target), []), here)


def _links(path: str, body: str, index: _Index, unsupported: dict[str, int]) -> tuple[list[Link], list[str], list[str]]:
    """Ссылки заметки на заметки, пути вложений и ссылки в никуда (как записаны)."""
    text = code_free(body)
    links: list[Link] = []
    files: list[str] = []
    dangling: list[str] = []
    for m in _WIKI.finditer(text):
        inner = m.group(2)                            # ![[Заметка]] — тоже ссылка, ![[файл]] — вложение
        target, _, label = inner.partition("|")
        target = target.rstrip("\\").strip()          # [[Заметка\|подпись]] в таблице
        name, _, section = target.partition("#")
        if section.startswith("^"):
            unsupported["block_ref"] = unsupported.get("block_ref", 0) + 1
        name = name.strip()
        if not name:                                  # [[#Раздел]] — ссылка внутри той же заметки
            continue
        note = index.note(name, path)
        if note is not None:
            links.append(Link(note, m.group(0), label.strip() or None, m.start()))
            continue
        file = index.file(name, path)
        if file is not None:
            if file not in files:
                files.append(file)
            continue
        dangling.append(m.group(0))
        links.append(Link(None, m.group(0), label.strip() or None, m.start()))
    for m in _MD_NOTE.finditer(text):
        raw = unquote(m.group(2).strip("<>"))
        if _SCHEME.match(raw):                        # https:, mailto: — не заметка хранилища
            continue
        name = raw.partition("#")[0].strip()
        if not name:                                  # [подпись](#Раздел) — внутри той же заметки
            continue
        note = index.note(name, path)
        if note is not None:
            links.append(Link(note, m.group(0), m.group(1).strip() or None, m.start()))
            continue
        file = index.file(name, path)
        if file is not None:
            if file not in files:
                files.append(file)
            continue
        dangling.append(m.group(0))
        links.append(Link(None, m.group(0), m.group(1).strip() or None, m.start()))
    links.sort(key=lambda lk: lk.at)
    for m in _MD_EMBED.finditer(text):
        raw = m.group(1).strip("<>")
        if _SCHEME.match(raw):                        # https:, data: — не файл хранилища
            continue
        file = index.file(unquote(raw), path)
        if file is not None:
            if file not in files:
                files.append(file)
        else:
            dangling.append(m.group(0))
    return links, files, dangling


def read(root: Path, *, name: str | None = None, in_place: bool = False) -> Source:
    """Хранилище Obsidian в папке root → Source. Нет ни одной заметки — MigrationError. in_place — папка самого
    человека, а не распакованный архив: её документы остаются на месте (Source.in_place)."""
    root = Path(root)
    found, warnings, hidden = walk(root)
    source = Source(KIND, name or root.name or "Obsidian", warnings=warnings, in_place=in_place)
    if hidden.get(".obsidian"):
        source.unsupported["settings"] = hidden[".obsidian"]
    raw: dict[str, dict] = {}
    files: dict[str, tuple] = {}
    for rel, file, size in found:
        suffix = PurePosixPath(rel).suffix.lower()
        if suffix == ".md":
            data = read_bytes(file)
            text = data.decode("utf-8", errors="replace")
            note = notes_md.parse(text, PurePosixPath(rel).stem)
            meta = note["meta"]
            raw[rel] = {"note": note, "meta": meta, "hash": digest(data),
                        "aliases": list(dict.fromkeys(_strings(meta.get("aliases")) + _strings(meta.get("alias"))))}
        elif suffix in UNSUPPORTED_FILES:
            kind = UNSUPPORTED_FILES[suffix]
            source.unsupported[kind] = source.unsupported.get(kind, 0) + 1
        else:
            files[rel] = (file, size)
    if not raw:
        raise MigrationError(f"{root.name}: no notes (.md) in the folder", code="empty")
    index = _Index(raw, list(files))
    used: set[str] = set()
    for rel, item in raw.items():
        note, meta = item["note"], item["meta"]
        body = note["body"]
        dataview = sum(1 for m in _FENCE.finditer(body) if m.group(2).lower() in ("dataview", "dataviewjs"))
        if dataview:
            source.unsupported["dataview"] = source.unsupported.get("dataview", 0) + dataview
        if templater := len(_TEMPLATER.findall(code_free(body))):
            source.unsupported["templater"] = source.unsupported.get("templater", 0) + templater
        if blocks := len(_BLOCK.findall(code_free(body))):
            source.unsupported["block_ref"] = source.unsupported.get("block_ref", 0) + blocks
        links, attached, dangling = _links(rel, body, index, source.unsupported)
        used.update(attached)
        tail = note.get("tail") or ""
        tail_links, tail_attached, _ = _links(rel, tail, index, {}) if tail else ([], [], [])
        used.update(tail_attached)
        source.dangling += [(rel, text) for text in dangling]
        header = notes_md._tags(meta.get("tags")) + notes_md._tags(meta.get("tag"))
        tags = notes_md.merge(header, notes_md._tags(notes_md.body_tags(body)))
        source.notes.append(Note(
            path=rel, title=note["title"], body=body, tags=tags, aliases=item["aliases"], links=links,
            attachments=attached, created=_date(meta.get("created", meta.get("date"))),
            updated=_date(meta.get("updated", meta.get("modified"))), hash=item["hash"], folder=posix_parent(rel),
            kind=str(meta["kind"]) if meta.get("kind") else None,
            summary=str(meta.get("summary") or meta.get("description") or "").strip() or None,
            amemo_id=str(meta["amemo_id"]) if meta.get("amemo_id") else None, header_tags=header,
            cut=note.get("cut"), tail=tail, tail_links=tail_links, tail_attachments=tail_attached,
            tail_tags=notes_md._tags(notes_md.body_tags(tail)) if tail else [], description=note["description"]))
        if note.get("typed"):
            source.warnings.append(f"{rel}: {notes_md.BELOW}")
    source.attachments = [Attachment(rel, size, file) for rel, (file, size) in files.items()]
    source.unused = [rel for rel in files if rel not in used]
    return nfc(source)
