"""Экспорт карточек (литература 8.1, lit-26): .bib, .ris или .json для выбранных карточек и запомненные файлы.

Человек выбирает программу, amemo — формат. Пути к файлам идут в экспорт только с «С путями»: путь показывает имя
пользователя и папки. Рядом с PDF файл не пишется: папку запомненного файла выбирает человек (окно папки приложения
или поле пути, правило раздела 6.2), имя ставит amemo. Запомненный файл пишется только по «Обновить», во временный
файл с переименованием. Перед записью amemo сравнивает хэш того, что писал, с файлом на диске, приведя концы строк:
файл, правленный не amemo, не переписывается — «Файл изменён не amemo.», «Заменить» или «Сохранить рядом»."""
from __future__ import annotations

import hashlib
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from psycopg.types.json import Jsonb

from . import places, reference_list, visibility
from .cite import bibtex, csljson, ris
from .ids import uuid7

FORMATS = {"bibtex": (".bib", bibtex.write, "application/x-bibtex"),
           "ris": (".ris", ris.write, "application/x-research-info-systems"),
           "csl": (".json", csljson.write, "application/json")}
SOURCES = ("refs", "folder", "tag", "keys", "text")
MAX_FILES = 100                 # запомненных файлов: больше — старые надо забыть


class ExchangeError(Exception):
    def __init__(self, code: str, message: str, **details):
        super().__init__(message)
        self.code, self.details = code, details


def _source(source) -> dict:
    """Что идёт в экспорт: ровно одно из refs, folder, tag, keys или text."""
    if not isinstance(source, dict):
        raise ExchangeError("bad_request", "source: one of refs, folder, tag, keys or text")
    given = {k: v for k, v in source.items() if k in SOURCES and v not in (None, [], "")}
    if len(given) != 1 or set(source) - set(SOURCES):
        raise ExchangeError("bad_request", "source: one of refs, folder, tag, keys or text")
    (name, value), = given.items()
    if name in ("refs", "keys"):
        if not isinstance(value, list) or not all(isinstance(x, str) for x in value):
            raise ExchangeError("bad_request", f"{name}: a list of strings")
        return {name: value[:reference_list.MAX_RECORDS]}
    if not isinstance(value, str):
        raise ExchangeError("bad_request", f"{name}: a string")
    return {name: value}


def paths_of(conn, ids: list[str]) -> dict[str, list[str]]:
    """{atm:id: [путь файла]} — места, которые сейчас есть, файлов собственных источников карточек."""
    out: dict[str, list[str]] = {}
    for ref in ids:
        rows = conn.execute(
            "SELECT DISTINCT p.value FROM atom_current r JOIN source s ON s.atom_revision_id = r.id "
            "JOIN object_place p ON p.object_id = s.object_id JOIN atom a ON a.id = r.atom_id "
            "WHERE r.atom_id = %s AND s.quote IS NULL AND p.kind = 'path' AND p.gone_at IS NULL "
            f"AND {visibility.sql('a')} ORDER BY p.value", (ref[4:],)).fetchall()
        if rows:
            out[ref] = [r[0] for r in rows]
    return out


def text_of(conn, source: dict, fmt: str, *, with_paths: bool = False) -> tuple[str, int]:
    """(текст файла, сколько карточек)."""
    if fmt not in FORMATS:
        raise ExchangeError("bad_request", "format: bibtex, ris or csl")
    try:
        cards = reference_list.collect(conn, **_source(source))
    except reference_list.ListError as e:
        raise ExchangeError(e.code, str(e), **e.details) from None
    paths = paths_of(conn, [c["id"] for c in cards]) if with_paths else None
    return FORMATS[fmt][1](cards, paths=paths), len(cards)


def _base(source: dict) -> str:
    if source.get("folder"):
        name = str(source["folder"]).rstrip("/").rsplit("/", 1)[-1]
    elif source.get("tag"):
        name = str(source["tag"]).lstrip("#")
    else:
        name = "references"
    name = re.sub(r"[^\w\-]+", "-", name).strip("-.")[:60]
    return name or "references"


def export(conn, source, fmt: str, *, with_paths: bool = False) -> dict:
    """Экспорт одним файлом для «Сохранить»: {text, name, mime, count}."""
    source = _source(source)
    text, count = text_of(conn, source, fmt, with_paths=with_paths)
    return {"text": text, "name": _base(source) + FORMATS[fmt][0], "mime": FORMATS[fmt][2], "count": count}


# --- запомненные файлы ---

def _hash(text: str) -> str:
    """Хэш с концами строк \\n: файл, который редактор сохранил с другими концами строк, не изменён."""
    return hashlib.sha256(text.replace("\r\n", "\n").replace("\r", "\n").encode("utf-8")).hexdigest()


def _free(folder: Path, base: str, ext: str) -> Path:
    for n in range(1, 1000):
        name = f"{base}{ext}" if n == 1 else f"{base}-{n}{ext}"
        if not (folder / name).exists():
            return folder / name
    raise ExchangeError("path_invalid", f"{folder}: no free name for {base}{ext}")


def _write(file: Path, text: str) -> None:
    temp = file.with_name(f".{file.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        temp.write_bytes(text.encode("utf-8"))
        os.replace(temp, file)
    finally:
        temp.unlink(missing_ok=True)


def _view(row) -> dict:
    file_id, place, host, fmt, selection, written_at = row
    local = places.path_of(host, place)
    shown = local or place
    return {"id": str(file_id), "name": re.split(r"[\\/]", shown)[-1], "folder": re.sub(r"[\\/][^\\/]*$", "", shown),
            "format": fmt, "paths": bool(selection.get("paths")), "source": selection.get("source"),
            "written_at": written_at.isoformat() if written_at else None, "reachable": local is not None}


COLUMNS = "id, place, host, format, selection, written_at"


def files(conn) -> list[dict]:
    rows = conn.execute(f"SELECT {COLUMNS} FROM bib_export ORDER BY added_at DESC").fetchall()
    return [_view(r) for r in rows]


def remember(conn, folder: Path, source, fmt: str, *, with_paths: bool = False) -> dict:
    """Запомнить файл в папке folder (проверена по правилу 6.2) и записать его в первый раз: имя ставит amemo,
    файл с таким именем, который уже лежит в папке, не трогается — берётся свободное имя."""
    source = _source(source)
    if conn.execute("SELECT count(*) FROM bib_export").fetchone()[0] >= MAX_FILES:
        raise ExchangeError("bad_request", f"at most {MAX_FILES} remembered files")
    text, _ = text_of(conn, source, fmt, with_paths=with_paths)
    file = _free(Path(folder), _base(source), FORMATS[fmt][0])
    _write(file, text)
    where = places.form(file)
    row = conn.execute(
        "INSERT INTO bib_export (id, place, host, format, selection, written_hash, written_at) "
        f"VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING {COLUMNS}",
        (uuid7(), where.value, where.host, fmt, Jsonb({"source": source, "paths": with_paths}), _hash(text),
         datetime.now(timezone.utc))).fetchone()
    return _view(row)


def refresh(conn, file_id, how: str | None = None) -> dict:
    """«Обновить»: записать файл заново. Файл на диске изменён не amemo — ExchangeError export_changed, пока человек
    не выбрал how: replace («Заменить») или beside («Сохранить рядом» — новое имя, файл человека цел)."""
    row = conn.execute("SELECT place, host, format, selection, written_hash FROM bib_export WHERE id = %s",
                       (file_id,)).fetchone()
    if row is None:
        raise ExchangeError("not_found", "no such remembered file")
    place, host, fmt, selection, written = row
    local = places.path_of(host, place)
    if local is None:
        raise ExchangeError("path_invalid", "this side cannot reach the file")
    file = Path(local)
    if not file.parent.is_dir():
        raise ExchangeError("path_not_found", "the folder of the file is gone")
    if file.exists():
        try:
            disk = file.read_bytes().decode("utf-8", errors="replace")
        except OSError as e:
            raise ExchangeError("path_not_found", str(e)) from None
        if _hash(disk) != written:
            if how not in ("replace", "beside"):
                raise ExchangeError("export_changed", "the file was changed elsewhere")
            if how == "beside":
                stem = file.stem
                file = _free(file.parent, re.sub(r"-\d+$", "", stem), file.suffix)
    text, _ = text_of(conn, selection["source"], fmt, with_paths=bool(selection.get("paths")))
    _write(file, text)
    where = places.form(file)
    row = conn.execute(
        "UPDATE bib_export SET place = %s, host = %s, written_hash = %s, written_at = %s WHERE id = %s "
        f"RETURNING {COLUMNS}", (where.value, where.host, _hash(text), datetime.now(timezone.utc), file_id)).fetchone()
    return _view(row)


def forget(conn, file_id) -> None:
    """«Забыть»: amemo больше не пишет этот файл; сам файл остаётся на диске."""
    conn.execute("DELETE FROM bib_export WHERE id = %s", (file_id,))
