"""Источник Notion: выгрузка «Markdown & CSV» → Source (спецификация 2026-12-14-amemo-migration-notion-evernote-design).

Страница — «Название <32 hex>.md», её подстраницы и файлы — в папке «Название <32 hex>/». Название — первая строка
«# …» (она из текста убирается), иначе имя файла; id убирается из названий, папок и имени кристалла. База данных —
«Имя <id>.csv» (и «Имя <id>_all.csv») и папка «Имя <id>/» со страницей на строку; CSV записью не становится и
считается (database — по одной на базу: виды и формулы не переносятся). Строка базы: после названия строки
«Свойство: значение» до пустой строки — в начало текста списком «- Свойство: значение»; свойство Tags / Теги /
Tag / Тег (значения через запятую) — ещё и теги.

Ссылки — Markdown с %-кодированным путём от папки страницы. На страницу выгрузки — связь, а в тексте
[[Название]] или [[Название|подпись]]; на файл выгрузки — вложение (текст не меняется); на страницу, которой нет,
на CSV базы или на файл, которого нет, — ссылка в никуда. Адреса со схемой (https:, mailto:) — не страницы; абзац
из одного внешнего адреса (не notion.so) — встраивание: адрес остаётся, счёт embed. Код не читается.

Большая выгрузка — внешний zip с частями «…Part-N.zip»: если в корне нет страниц, а есть архивы .zip, части
распаковываются (migrate.unpack_parts: те же проверки и общие пределы) в work/notion и читаются оттуда; повторное
чтение тех же частей их не распаковывает заново.

Путь заметки (import_path) — путь .md внутри выгрузки (с id), хэш — sha256 файла. Дат Notion в Markdown не
выгружает: created и updated пустые."""
from __future__ import annotations

import json
import re
import shutil
import unicodedata
from pathlib import Path, PurePosixPath
from urllib.parse import unquote

from .. import notes_md
from . import (Attachment, Link, MigrationError, Note, Source, digest, nfc, posix_parent, read_bytes, unpack_parts,
               walk)
from .obsidian import code_free

KIND = "notion"
TAG_PROPERTIES = frozenset({"tags", "теги", "tag", "тег"})
_ID = re.compile(r"\s+[0-9a-f]{32}$", re.I)
_LINK = re.compile(r"(!?)\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+\"[^\"\n]*\")?\s*\)")
_SCHEME = re.compile(r"^[a-z][a-z0-9+.-]*:", re.I)
_PROPERTY = re.compile(r"^([^:\n]{1,100}):[ \t]?(.*)$")
_EMBED = re.compile(r"^[ \t]*(?:<?(https?://[^\s>]+)>?|\[[^\]\n]*\]\((https?://[^)\s]+)\))[ \t]*$", re.M | re.I)
_NOTION_HOST = re.compile(r"^https?://([a-z0-9-]+\.)*notion\.(so|site)(/|$)", re.I)


def clean(name: str) -> str:
    """Имя без id Notion: «Кампус 0123…cdef» → «Кампус»; «Задачи <id>_all» → «Задачи»."""
    base = name[:-4] if name.endswith("_all") and _ID.search(name[:-4]) else name
    return _ID.sub("", base).strip() or base


def _key(path: str) -> str:
    return unicodedata.normalize("NFC", path).casefold()


def _relative(here: str, target: str) -> str | None:
    """Путь цели от папки страницы; выше корня выгрузки — None."""
    parts: list[str] = list(PurePosixPath(here).parent.parts)
    for part in PurePosixPath(target).parts:
        if part == "..":
            if not parts:
                return None
            parts.pop()
        elif part not in (".", "/"):
            parts.append(part)
    return "/".join(parts)


def _parts_root(root: Path, work: Path) -> Path | None:
    """Выгрузка по частям: в корне нет страниц .md, есть архивы .zip → папка распакованных частей (work/notion)."""
    entries = [e for e in root.iterdir() if not e.name.startswith(".")]
    zips = sorted(e for e in entries if e.is_file() and not e.is_symlink() and e.suffix.lower() == ".zip")
    if not zips or any(e.suffix.lower() == ".md" for e in entries) or any(e.is_dir() for e in entries):
        return None
    dest = Path(work) / "notion"
    stamp = json.dumps([[z.name, z.stat().st_size, z.stat().st_mtime_ns] for z in zips])
    mark = Path(work) / "notion.parts"
    if not (dest.is_dir() and mark.is_file() and mark.read_text(encoding="utf-8") == stamp):
        shutil.rmtree(dest, ignore_errors=True)
        mark.unlink(missing_ok=True)
        unpack_parts(zips, dest)
        mark.write_text(stamp, encoding="utf-8")
    inner = [e for e in dest.iterdir() if not e.name.startswith(".")]
    if len(inner) == 1 and inner[0].is_dir() and not inner[0].is_symlink():
        return inner[0]
    return dest


def _properties(body: str) -> tuple[list[tuple[str, str]], str]:
    """Свойства строки базы в начале текста (до пустой строки) и остальной текст."""
    lines = body.split("\n")
    i = 0
    while i < len(lines) and not lines[i].strip():
        i += 1
    props: list[tuple[str, str]] = []
    while i < len(lines) and lines[i].strip() and (m := _PROPERTY.match(lines[i].strip())):
        props.append((m.group(1).strip(), m.group(2).strip()))
        i += 1
    if not props:
        return [], body
    return props, "\n".join(lines[i:]).strip("\n")


def read(root: Path, work: Path, *, name: str | None = None) -> Source:
    """Выгрузка Notion в папке root (распакованный zip или папка с частями) → Source. Нет страниц — MigrationError."""
    root = Path(root)
    parts = _parts_root(root, work)
    if parts is not None:
        root = parts
    found, warnings, _ = walk(root)
    pages: dict[str, tuple[Path, bytes]] = {}
    files: dict[str, tuple[Path, int]] = {}
    databases: set[str] = set()
    for rel, file, size in found:
        suffix = PurePosixPath(rel).suffix.lower()
        if suffix == ".md":
            pages[rel] = (file, read_bytes(file))
        elif suffix == ".csv":
            stem = re.sub(r"_all$", "", rel[:-4])
            databases.add(stem)
        else:
            files[rel] = (file, size)
    if not pages:
        raise MigrationError(f"{root.name}: no Notion pages (.md) in the export", code="empty")

    top = [rel for rel in pages if "/" not in rel]
    if name and not name.lower().startswith("export-"):
        proposed = clean(name)
    elif len(top) == 1:
        proposed = clean(PurePosixPath(top[0]).stem)
    else:
        proposed = "Notion"
    source = Source(KIND, proposed, warnings=warnings)
    if databases:
        source.unsupported["database"] = len(databases)

    titles: dict[str, str] = {}
    texts: dict[str, str] = {}
    for rel, (_, data) in pages.items():
        text = data.decode("utf-8", errors="replace").lstrip("﻿").replace("\r\n", "\n")
        first, _, rest = text.partition("\n")
        if first.startswith("# ") and first[2:].strip():
            titles[rel], texts[rel] = first[2:].strip(), rest.lstrip("\n")
        else:
            titles[rel], texts[rel] = clean(PurePosixPath(rel).stem), text
    page_key = {_key(rel): rel for rel in pages}
    file_key = {_key(rel): rel for rel in files}
    db_key = {_key(d) for d in databases}
    used: set[str] = set()

    for rel in sorted(pages):
        body = texts[rel]
        tags: list[str] = []
        folder = posix_parent(rel)
        if folder is not None and _key(folder) in db_key:           # строка базы
            props, rest = _properties(body)
            if props:
                block = "\n".join(f"- {k}: {v}" if v else f"- {k}:" for k, v in props)
                body = block + ("\n\n" + rest if rest else "")
                for k, v in props:
                    if k.casefold() in TAG_PROPERTIES:
                        tags += [t.strip() for t in v.split(",") if t.strip()]
        scan = code_free(body)
        embeds = sum(1 for m in _EMBED.finditer(scan) if not _NOTION_HOST.match(m.group(1) or m.group(2)))
        if embeds:
            source.unsupported["embed"] = source.unsupported.get("embed", 0) + embeds
        links: list[Link] = []
        attached: list[str] = []
        edits: list[tuple[int, int, str]] = []
        for m in _LINK.finditer(scan):
            raw = m.group(3).strip("<>")
            if _SCHEME.match(raw):
                continue
            target = unquote(raw.partition("#")[0]).strip()
            if not target:                                          # [подпись](#раздел) — внутри страницы
                continue
            label = m.group(2).strip()
            written = body[m.start():m.end()]
            resolved = _relative(rel, target)
            key = _key(resolved) if resolved is not None else None
            if key in page_key:
                page = page_key[key]
                title = titles[page]
                links.append(Link(page, written, label or None, m.start()))
                shown = f"[[{title}]]" if not label or label == title else f"[[{title}|{label}]]"
                edits.append((m.start(), m.end(), shown))
            elif key in file_key:
                path = file_key[key]
                if path not in attached:
                    attached.append(path)
            else:
                source.dangling.append((rel, written))
                if not m.group(1):
                    links.append(Link(None, written, label or None, m.start()))
        for start, end, shown in reversed(edits):
            body = body[:start] + shown + body[end:]
        used.update(attached)
        source.notes.append(Note(
            path=rel, title=titles[rel], body=body, tags=notes_md._tags(tags), links=links, attachments=attached,
            hash=digest(pages[rel][1]),
            folder="/".join(clean(p) for p in folder.split("/")) if folder else None))
    source.attachments = [Attachment(rel, size, file) for rel, (file, size) in files.items()]
    source.unused = [rel for rel in files if rel not in used]
    return nfc(source)
