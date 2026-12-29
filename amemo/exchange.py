"""Экспорт карточек (литература 8.1, lit-26): .bib, .ris или .json для выбранных карточек и запомненные файлы.

Человек выбирает программу, amemo — формат. Пути к файлам идут в экспорт только с «Указать, где лежат файлы»: путь
показывает имя пользователя и папки. Рядом с PDF файл не пишется: папку запомненного файла выбирает человек (окно
папки приложения или поле пути, правило раздела 6.2), имя ставит amemo. Запомненный файл пишется только по «Обновить»,
во временный файл с переименованием. Перед записью amemo сравнивает хэш того, что писал, с файлом на диске, приведя
концы строк: файл, правленный не amemo, не переписывается — «Файл изменён не amemo.», «Заменить» или «Сохранить
рядом»."""
from __future__ import annotations

import hashlib
import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from psycopg.types.json import Jsonb

from . import cards, places, records, reference_list, visibility
from .cite import bibtex, csljson, ris
from .ids import uuid7

FORMATS = {"bibtex": (".bib", bibtex.write, "application/x-bibtex"),
           "ris": (".ris", ris.write, "application/x-research-info-systems"),
           "csl": (".json", csljson.write, "application/json")}
SOURCES = ("refs", "folder", "tag", "keys", "text", "all")
MAX_FILES = 100                 # запомненных файлов: больше — старые надо забыть


class ExchangeError(Exception):
    def __init__(self, code: str, message: str, **details):
        super().__init__(message)
        self.code, self.details = code, details


def _source(source) -> dict:
    """Что идёт в экспорт: ровно одно из refs, folder, tag, keys, text или all (все карточки, «Экспорт» в «Ещё»)."""
    if not isinstance(source, dict):
        raise ExchangeError("bad_request", "source: one of refs, folder, tag, keys, text or all")
    given = {k: v for k, v in source.items() if k in SOURCES and v not in (None, [], "")}
    if len(given) != 1 or set(source) - set(SOURCES):
        raise ExchangeError("bad_request", "source: one of refs, folder, tag, keys, text or all")
    (name, value), = given.items()
    if name == "all":
        if value is not True:
            raise ExchangeError("bad_request", "all: true")
        return {name: value}
    if name in ("refs", "keys"):
        if not isinstance(value, list) or not all(isinstance(x, str) for x in value):
            raise ExchangeError("bad_request", f"{name}: a list of strings")
        return {name: value}
    if not isinstance(value, str):
        raise ExchangeError("bad_request", f"{name}: a string")
    return {name: value}


def paths_of(conn, ids: list[str]) -> tuple[dict[str, list[str]], int]:
    """({atm:id: [путь файла]}, без пути) — места, которые сейчас есть, файлов собственных источников карточек; без
    пути — сколько карточек со своим файлом его не получили: файл без места, не найден, в облаке или в Zotero.
    Веб-страница — не файл."""
    out: dict[str, list[str]] = {}
    without = 0
    for card, found, file in conn.execute(
            "SELECT r.atom_id, array_agg(DISTINCT p.value ORDER BY p.value) FILTER (WHERE p.value IS NOT NULL), "
            "bool_or(o.kind = 'file') FROM atom_current r JOIN atom a ON a.id = r.atom_id "
            "JOIN source s ON s.atom_revision_id = r.id JOIN object o ON o.id = s.object_id "
            "LEFT JOIN object_place p ON p.object_id = o.id AND p.kind = 'path' AND p.gone_at IS NULL "
            f"WHERE r.atom_id = ANY(%s::uuid[]) AND s.quote IS NULL AND {visibility.sql('a')} GROUP BY r.atom_id",
            ([ref[4:] for ref in ids],)).fetchall():
        if found:
            out[f"atm:{card}"] = found
        elif file:
            without += 1
    return out, without


def text_of(conn, source: dict, fmt: str, *, with_paths: bool = False) -> tuple[str, int, dict]:
    """(текст файла, сколько карточек, чего в нём нет): missing — метки статьи без карточки; left — имена файлов,
    которые записи цитируют, а работа в файл не вошла (reference_list.collect); no_path — сколько карточек со своим
    файлом вышли без пути, когда пути просили (в CSL-JSON для них нет поля)."""
    if fmt not in FORMATS:
        raise ExchangeError("bad_request", "format: bibtex, ris or csl")
    missing: list[str] = []
    left: list[str] = []
    try:
        cards = reference_list.collect(conn, **_source(source), missing=missing, left=left)
    except reference_list.ListError as e:
        raise ExchangeError(e.code, str(e), **e.details) from None
    paths, without = paths_of(conn, [c["id"] for c in cards]) if with_paths and fmt != "csl" else (None, 0)
    return FORMATS[fmt][1](cards, paths=paths), len(cards), {"missing": missing, "left": left, "no_path": without}


def _apart(apart: dict) -> dict:
    """Поля ответа о том, чего в файле нет (text_of): только непустые."""
    return {name: value for name, value in apart.items() if value}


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
    """Экспорт одним файлом для «Сохранить файл»: {text, name, mime, count} и, если есть, missing, left, no_path."""
    source = _source(source)
    text, count, apart = text_of(conn, source, fmt, with_paths=with_paths)
    return {"text": text, "name": _base(source) + FORMATS[fmt][0], "mime": FORMATS[fmt][2], "count": count,
            **_apart(apart)}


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
    файл с таким именем, который уже лежит в папке, не трогается — берётся свободное имя. В ответе, как у export,
    missing, left и no_path."""
    source = _source(source)
    if conn.execute("SELECT count(*) FROM bib_export").fetchone()[0] >= MAX_FILES:
        raise ExchangeError("export_full", f"at most {MAX_FILES} remembered files")
    text, _, apart = text_of(conn, source, fmt, with_paths=with_paths)
    file = _free(Path(folder), _base(source), FORMATS[fmt][0])
    _write(file, text)
    where = places.form(file)
    row = conn.execute(
        "INSERT INTO bib_export (id, place, host, format, selection, written_hash, written_at) "
        f"VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING {COLUMNS}",
        (uuid7(), where.value, where.host, fmt, Jsonb({"source": source, "paths": with_paths}), _hash(text),
         datetime.now(timezone.utc))).fetchone()
    return {**_view(row), **_apart(apart)}


def refresh(conn, file_id, how: str | None = None) -> dict:
    """«Обновить»: записать файл заново. Файл на диске изменён не amemo — ExchangeError export_changed, пока человек
    не выбрал how: replace («Заменить») или beside («Сохранить рядом» — новое имя, файл человека цел). В ответе, как
    у export, missing, left и no_path."""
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
    text, _, apart = text_of(conn, selection["source"], fmt, with_paths=bool(selection.get("paths")))
    _write(file, text)
    where = places.form(file)
    row = conn.execute(
        "UPDATE bib_export SET place = %s, host = %s, written_hash = %s, written_at = %s WHERE id = %s "
        f"RETURNING {COLUMNS}", (where.value, where.host, _hash(text), datetime.now(timezone.utc), file_id)).fetchone()
    return {**_view(row), **_apart(apart)}


def forget(conn, file_id) -> None:
    """«Забыть»: amemo больше не пишет этот файл; сам файл остаётся на диске."""
    conn.execute("DELETE FROM bib_export WHERE id = %s", (file_id,))


# --- импорт (литература 8.2, lit-27) ---
# Файл из чужой программы — данные: предел размера и времени, ни одна команда файла не исполняется, ни один путь
# списка не открывается и не читается без нажатия. До «Добавить» ничего не пишется. Известная работа (правило
# 5.8) не получает второй карточки: заполняются только её пустые поля, отличия становятся предложениями; поле человека
# и поле проверенной карточки не меняются. Ключевые слова ждут предложением «Теги», заметки остаются в исходной
# записи (card_raw). Импорт отменяется одним действием: все его пакеты несут причину «import:<id>».

MAX_BYTES = 20 * 1024 * 1024     # файл больше — отказ import_too_large
SECONDS = 60.0                   # чтение дольше — отказ import_slow
PREVIEW = 3                      # первые записи как прочитаны
BATCH = 100
ORIGIN = "import"
LOCK = 0x616D656D6F494D50          # pg advisory lock of an import: "amemoIMP"
READERS = {"bibtex": bibtex.read, "ris": ris.read, "csl": csljson.read}
_LIVE = ("draft", "needs_review", "auto_verified", "verified")


def sniff(text: str, name: str | None = None) -> str:
    """Формат по содержимому, при равенстве — по расширению имени."""
    head = text.lstrip()[:4096]
    ext = (name or "").lower().rsplit(".", 1)[-1] if name and "." in name else ""
    if head[:1] in ("[", "{") and (ext == "json" or head[:1] == "["):
        return "csl"
    if re.search(r"^TY  - ", head, re.M):
        return "ris"
    if re.search(r"^\s*@\w+\s*[{(]", head, re.M) or ext == "bib":
        return "bibtex"
    if ext == "ris":
        return "ris"
    if ext == "json" or head[:1] == "{":
        return "csl"
    raise ExchangeError("import_format", "not a .bib, .ris or CSL-JSON file")


def parse(data: bytes, name: str | None = None, encoding: str | None = None, *,
          seconds: float = SECONDS) -> dict:
    """Прочитать файл без базы: {format, encoding, entries, unread}. Отказы: import_too_large, import_format,
    import_slow, bad_request (неизвестная кодировка)."""
    import time

    from .cite import encoding as enc
    if len(data) > MAX_BYTES:
        raise ExchangeError("import_too_large", f"the file is larger than {MAX_BYTES // (1024 * 1024)} MB",
                            limit=MAX_BYTES)
    if not data.strip():
        raise ExchangeError("import_format", "the file is empty")
    try:
        text, used = enc.decode(data, encoding)
    except ValueError as e:
        raise ExchangeError("bad_request", str(e)) from None
    # a NUL is no text and no database takes it; a lone surrogate cannot be written as UTF-8
    text = text.replace("\x00", "").encode("utf-8", "replace").decode("utf-8")
    fmt = sniff(text, name)
    try:
        got = READERS[fmt](text, deadline=time.monotonic() + seconds)
    except TimeoutError:
        raise ExchangeError("import_slow", "the file takes too long to read") from None
    except RecursionError:
        raise ExchangeError("import_format", "the file is nested too deep") from None
    return {"format": fmt, "encoding": used, **got}


def _raw_hash(raw: str) -> str:
    return hashlib.md5(raw.encode("utf-8")).hexdigest()


def _raws(conn, fmt: str) -> dict[str, uuid.UUID]:
    """Записи файлов, уже прочитанных раньше: md5 исходной записи → живая карточка."""
    rows = conn.execute(
        "SELECT DISTINCT ON (md5(r.body)) md5(r.body), r.atom_id FROM card_raw r JOIN atom a ON a.id = r.atom_id "
        "WHERE r.format = %s AND a.status = ANY(%s) ORDER BY md5(r.body), r.received_at",
        (fmt, list(_LIVE))).fetchall()
    return {h: records.follow(conn, atom) for h, atom in rows}


def _known(conn, crystal, entry: dict, raws: dict) -> uuid.UUID | None:
    """Карточка той же работы: та же исходная запись, прочитанная раньше; или по правилу 5.8 — общий доверенный
    идентификатор работы (ISBN — только книга с книгой), типы согласны, названия согласны."""
    from . import card_pairs
    atom = raws.get(_raw_hash(entry["raw"]))
    if atom is not None:
        return atom
    bib = entry["bib"]
    me = {"bib": bib, "by": {k: ORIGIN for k in bib}}
    for kind, value, _, _ in cards.keys(bib, me["by"]):
        if kind not in card_pairs.WORK_KEYS:
            continue
        rows = conn.execute(
            "SELECT k.atom_id, r.payload FROM card_key k JOIN atom a ON a.id = k.atom_id "
            "JOIN atom_current r ON r.atom_id = a.id WHERE k.kind = %s AND k.value = %s AND k.trusted "
            "AND a.kind = 'document' AND a.status = ANY(%s) AND a.crystal IS NOT DISTINCT FROM %s ORDER BY a.created_at",
            (kind, value, list(_LIVE), crystal)).fetchall()
        for atom_id, payload in rows:
            other = {"bib": (payload or {}).get("bib") or {}, "by": (payload or {}).get("bib_by") or {}}
            if card_pairs._work_key(kind, value, me, other) and card_pairs.types_agree(bib, other["bib"]) \
                    and card_pairs.titles_agree(me, other):
                return atom_id
    return None


def _first(entry: dict) -> dict:
    """Запись предпросмотра: название, авторы, год, тип — как прочитаны."""
    bib = entry["bib"]
    people = [p.get("family") or p.get("literal") or "" for p in bib.get("author") or bib.get("editor") or []]
    parts = (bib.get("issued") or {}).get("date-parts") or [[]]
    return {"line": entry["line"], "title": bib.get("title") or "", "authors": [p for p in people if p][:3],
            "year": parts[0][0] if parts and parts[0] else None, "type": bib.get("type") or "document"}


def inspect(conn, data: bytes, name: str | None = None, encoding: str | None = None) -> dict:
    """Предпросмотр: ничего не пишет. {format, encoding, entries, new, known, files, unread, first}."""
    from . import crystals
    got = parse(data, name, encoding)
    crystal = crystals.main_id(conn)
    raws = _raws(conn, got["format"])
    fresh = [e for e in got["entries"] if _known(conn, crystal, e, raws) is None]
    known = len(got["entries"]) - len(fresh)
    return {"format": got["format"], "encoding": got["encoding"], "entries": len(got["entries"]),
            "new": len(got["entries"]) - known, "known": known,
            "files": sum(len(e["files"]) for e in got["entries"]),
            "files_found": _found(list(dict.fromkeys(path for e in fresh for path in e["files"]))),
            "unread": got["unread"][:100], "unread_count": len(got["unread"]),
            "first": [_first(e) for e in got["entries"][:PREVIEW]]}


def _offer(conn, atom_id: uuid.UUID, fields: dict, at: datetime) -> bool:
    """Предложение импорта; то же открытое или уже решённое второй раз не ставится. created_at — время импорта:
    по нему отмена импорта снимает его предложения."""
    same = conn.execute("SELECT 1 FROM card_proposal WHERE atom_id = %s AND origin = %s AND fields = %s::jsonb",
                        (atom_id, ORIGIN, json.dumps(fields, ensure_ascii=False))).fetchone()
    if same is not None:
        return False
    conn.execute("INSERT INTO card_proposal (id, atom_id, revision_id, origin, fields, created_at) VALUES "
                 "(%s, %s, (SELECT id FROM atom_current WHERE atom_id = %s), %s, %s, %s)",
                 (uuid7(), atom_id, atom_id, ORIGIN, json.dumps(fields, ensure_ascii=False), at))
    return True


def _body(entry: dict, ref: str) -> dict:
    bib = entry["bib"]
    label = cards.label(bib, entry.get("bib_en"))
    if not label:
        who = next((p.get("family") or p.get("literal") for p in bib.get("author") or [] if isinstance(p, dict)), "")
        label = {cards.language(bib): who or entry.get("key") or "—"}
    body: dict = {"ref": ref, "kind": "document", "label": label, "bib": bib}
    if entry.get("bib_en"):
        body["bib_en"] = entry["bib_en"]
    return body


def _write_new(conn, store, docs, plans: list[dict], *, agent: str, reason: str, fmt: str, at: datetime) -> int:
    """Новые карточки пакетами; пакет отклонён — каждая отдельно, чтобы одна запись не держала другие. Исходная
    запись и предложение тегов — в той же транзакции, что карточка."""
    from . import check

    def keep(plan: dict, atom: uuid.UUID) -> None:
        plan["atom"] = atom
        conn.execute("INSERT INTO card_raw (id, atom_id, format, body, agent) VALUES (%s, %s, %s, %s, %s)",
                     (uuid7(), atom, fmt, plan["entry"]["raw"], agent))
        if plan["entry"]["tags"]:
            _offer(conn, atom, {"tags": plan["entry"]["tags"]}, at)

    def submit(chunk: list[dict]) -> list[uuid.UUID]:
        result = check.submit(conn, store, docs, [check.Proposal("atom", _body(p["entry"], f"@i{i}"))
                                                  for i, p in enumerate(chunk)],
                              agent=agent, card_origin=ORIGIN, reason=reason, meet=False)
        return [uuid.UUID(str(r["record_id"])) for r in result.records] if result.state == "approved" else []
    import psycopg

    added = 0
    for start in range(0, len(plans), BATCH):
        chunk = plans[start:start + BATCH]
        # an entry the database refuses (read-8 import-second-3) only takes its chunk to single entries
        try:
            with conn.transaction():
                ids = submit(chunk)
                for p, atom in zip(chunk, ids):
                    keep(p, atom)
        except psycopg.Error:
            for p in chunk:
                p.pop("atom", None)
            ids = []
        if ids:
            added += len(ids)
            continue
        for p in chunk:
            try:
                with conn.transaction():
                    one = submit([p])
                    if one:
                        keep(p, one[0])
            except psycopg.Error:
                p.pop("atom", None)
                one = []
            if one:
                added += 1
            else:
                p["refused"] = True
    from . import card_pairs
    for p in plans:
        if p.get("atom") is not None:
            try:
                card_pairs.meet(conn, p["atom"], agent=agent)
            except Exception:                         # noqa: BLE001 — встреча не валит импорт
                pass
    return added


def _fill_known(conn, store, docs, atom_id: uuid.UUID, entry: dict, *, agent: str, reason: str,
                at: datetime) -> int:
    """Известная карточка: пустые поля заполняются, отличия — предложениями; у проверенной — всё предложением. Метка
    файла остаётся ещё одним именем карточки. Ответ — сколько предложений поставлено."""
    from . import check
    from .cite import citekeys
    row = conn.execute("SELECT r.n, r.payload, a.status FROM atom_current r JOIN atom a ON a.id = r.atom_id "
                       "WHERE r.atom_id = %s", (atom_id,)).fetchone()
    if row is None or not isinstance(row[1], dict) or not isinstance(row[1].get("bib"), dict):
        return 0
    n, payload, status = row
    bib = dict(payload["bib"])
    verified = status == "verified"
    fresh = dict(entry["bib"])
    theirs = fresh.pop("citation-key", None)
    if citekeys.valid(theirs) and theirs != bib.get("citation-key"):
        conn.execute("INSERT INTO cite_key (key, atom_id, main, origin) VALUES (%s, %s, false, 'import') "
                     "ON CONFLICT DO NOTHING", (theirs, atom_id))
    offers: dict = {}
    for name, value in fresh.items():
        if bib.get(name) == value:
            continue
        if bib.get(name) in (None, "", [], {}) and not verified:
            bib[name] = value
        else:
            offers[name] = {"value": value, "origin": ORIGIN}
    proposals = 0
    if bib != payload["bib"]:
        body = {k: v for k, v in payload.items() if k != "bib_by"}
        body["bib"] = bib
        check.submit(conn, store, docs, [check.Proposal("atom", body, record_id=atom_id, base_revision=n)],
                     agent=agent, card_origin=ORIGIN, reason=reason, meet=False)
    if offers and _offer(conn, atom_id, offers, at):
        proposals += 1
    if entry["tags"] and _offer(conn, atom_id, {"tags": entry["tags"]}, at):
        proposals += 1
    return proposals


def run(conn, store, docs, data: bytes, name: str | None = None, encoding: str | None = None, *,
        agent: str, new_only: bool = False) -> dict:
    """«Добавить» импорта: {id, format, encoding, added, proposals, known, unread}. Ту же запись второй раз — ничего."""
    got = parse(data, name, encoding)
    # one import at a time (read-8 import-second-4): a second press while the first runs would see its cards as new
    if not conn.execute("SELECT pg_try_advisory_lock(%s)", (LOCK,)).fetchone()[0]:
        raise ExchangeError("import_busy", "another import is running")
    try:
        return _run(conn, store, docs, got, name, agent=agent, new_only=new_only)
    finally:
        conn.execute("SELECT pg_advisory_unlock(%s)", (LOCK,))


def _run(conn, store, docs, got: dict, name: str | None, *, agent: str, new_only: bool = False) -> dict:
    from . import crystals
    fmt = got["format"]
    import_id, at = uuid7(), datetime.now(timezone.utc)
    reason = f"import:{import_id}"
    crystal = crystals.main_id(conn)
    raws = _raws(conn, fmt)
    new: list[dict] = []
    known: list[tuple[uuid.UUID, dict]] = []
    for entry in got["entries"]:
        atom = _known(conn, crystal, entry, raws)
        if atom is None:
            new.append({"entry": entry})
        else:
            known.append((atom, entry))
    seen_raw: set[str] = set()
    plans = []                                          # the same entry twice in one file: one card
    for p in new:
        h = _raw_hash(p["entry"]["raw"])
        if h in seen_raw:
            continue
        seen_raw.add(h)
        plans.append(p)
    conn.execute("INSERT INTO bib_import (id, file_name, format, encoding, entries, at) VALUES (%s, %s, %s, %s, %s, %s)",
                 (import_id, (name or "")[:255] or "references", fmt, got["encoding"], len(got["entries"]), at))
    added = _write_new(conn, store, docs, plans, agent=agent, reason=reason, fmt=fmt, at=at)
    import psycopg

    proposals = 0
    failed: list[dict] = []
    for atom, entry in ([] if new_only else known):
        try:
            with conn.transaction():
                proposals += _fill_known(conn, store, docs, atom, entry, agent=agent, reason=reason, at=at)
        except psycopg.Error:
            failed.append({"line": entry["line"], "reason": "refused"})
    unread = list(got["unread"]) + [{"line": p["entry"]["line"], "reason": "refused"} for p in plans
                                    if p.get("refused")] + failed
    files = sum(len(p["entry"]["files"]) for p in plans if p.get("atom") is not None)
    return {"id": str(import_id), "format": fmt, "encoding": got["encoding"], "added": added,
            "proposals": proposals, "known": len(known), "files": files, "unread": unread[:100],
            "unread_count": len(unread)}


def undo(conn, import_id, *, agent: str) -> dict:
    """Отменить импорт целиком. Новые карточки импорта выходят из оборота, если после импорта их правил только он сам
    (и «Привязать файлы»); карточку, которую человек уже правил, отмена не трогает (skipped). Поля, которые импорт
    заполнил у известных карточек, возвращаются отменой их пакетов; открытые предложения импорта снимаются."""
    import psycopg

    from . import api, merges
    row = conn.execute("SELECT at FROM bib_import WHERE id = %s", (import_id,)).fetchone()
    if row is None:
        raise ExchangeError("not_found", "no such import")
    reason = f"import:{import_id}"
    made = {r[0] for r in conn.execute(
        "SELECT r.atom_id FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id WHERE c.reason = %s "
        "AND r.n = 1", (reason,))}
    undone = skipped = 0
    # У одной работы могло быть несколько записей. Сначала снимаем привязки самого импорта,
    # в одной транзакции с отменой объединения: останется карточка — останутся и её файлы.
    unmerged: set[uuid.UUID] = set()
    for merge_id, a, b, joined in conn.execute(
            "SELECT id, survivor, retired, survivor_after FROM record_merge WHERE undone_at IS NULL "
            "AND survivor = ANY(%s) AND retired = ANY(%s) ORDER BY created_at DESC",
            (list(made), list(made))).fetchall():
        with conn.transaction():
            records._ensure_agent(conn, agent)
            records._lock_many(conn, [("atom", x) for x in sorted([a, b])])
            attached = conn.execute(
                "SELECT bool_and(c.reason IS NOT DISTINCT FROM %s AND r.review_state = 'none') "
                "FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                "WHERE r.atom_id = %s AND r.n > %s", (reason, a, joined)).fetchone()[0]
            if attached:
                before = records.Item("atom", merges._text_at(conn, a, joined), a, restore_revision=joined)
                records.commit(conn, [before], agent=agent, reason="undo of an import")
            if not merges.undoable(conn, merge_id)[0]:
                raise psycopg.Rollback()
            merges.undo(conn, merge_id, agent=agent)
            unmerged.update((a, b))
    for atom in sorted(made, key=str):
        status = conn.execute("SELECT status FROM atom WHERE id = %s", (atom,)).fetchone()
        if status is None or status[0] not in _LIVE:
            continue
        later = conn.execute(
            "SELECT 1 FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id WHERE r.atom_id = %s "
            "AND c.reason IS DISTINCT FROM %s LIMIT 1", (atom, reason)).fetchone()
        if later is not None and atom not in unmerged:
            skipped += 1
            continue
        with conn.transaction():
            records.set_status(conn, "atom", atom, records.REVERTED_STATUS, agent=agent, reason="undo of an import")
            _unlink_import(conn, import_id, atom)
        undone += 1
    sets = [r[0] for r in conn.execute(
        "SELECT c.id FROM changeset c WHERE c.reason = %s AND c.state = 'approved' AND EXISTS (SELECT 1 FROM "
        "atom_revision r WHERE r.changeset_id = c.id AND NOT r.atom_id = ANY(%s)) AND NOT EXISTS (SELECT 1 FROM "
        "changeset u WHERE u.reason = 'undo of an import: ' || c.id::text) ORDER BY c.created_at DESC",
        (reason, list(made)))]
    for cs in sets:                 # a batch taken back by an earlier undo is not taken back twice
        out = api.revert_changeset(conn, cs, agent=agent, reason=f"undo of an import: {cs}")
        undone += len(out.get("retired") or []) + len(out.get("restored") or [])
        skipped += len(out.get("skipped") or [])
    conn.execute("UPDATE card_proposal SET state = 'declined', decided_at = now(), decided_by = %s "
                 "WHERE origin = %s AND created_at = %s AND state = 'open'", (agent, ORIGIN, row[0]))
    # a card the person changed since stays, and is named: the import can be undone again after it is dealt with
    if not skipped:
        conn.execute("DELETE FROM bib_import WHERE id = %s", (import_id,))
    return {"undone": undone, "skipped": skipped}


def _unlink_import(conn, import_id, card) -> None:
    """Убираем только новое место без других пользователей. Сам файл и прежние места не трогаем."""
    from . import document_list
    conn.execute(
        "WITH gone AS (UPDATE object_place p SET gone_at = now() FROM bib_import_place m, object o "
        "WHERE m.import_id = %s AND m.card = %s AND p.id = m.place_id AND p.gone_at IS NULL "
        "AND o.id = p.object_id AND NOT EXISTS (" + document_list.ATTACHMENT + ") "
        "AND NOT EXISTS (SELECT 1 FROM object_copy c JOIN object_version v ON v.digest = c.digest "
        "WHERE v.object_id = p.object_id) "
        "AND NOT EXISTS (SELECT 1 FROM object_place q WHERE q.object_id = p.object_id "
        "AND q.id <> p.id AND q.gone_at IS NULL) "
        "AND NOT EXISTS (SELECT 1 FROM object_version v WHERE v.object_id = p.object_id AND v.n > p.n) "
        "AND NOT EXISTS (SELECT 1 FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
        "JOIN atom a ON a.id = r.atom_id WHERE s.object_id = p.object_id AND a.status = ANY(%s)) "
        "RETURNING p.object_id, p.n) INSERT INTO document_preference (object_id, version, archived) "
        "SELECT object_id, n, true FROM gone ON CONFLICT (object_id) DO NOTHING", (import_id, card, list(_LIVE)))


# --- файлы, названные в списке (8.2): места, а не копии; читаются по нажатию «Добавить» ---


def _remote(path: str) -> bool:
    """Путь списка ведёт на другую машину (\\\\сервер\\…, //сервер/…, подключённый диск): amemo сам его не открывает
    и не смотрит, есть ли он (9.4, read-9 files-import-1)."""
    try:
        return places.network(places.form(path.strip()))
    except (ValueError, places.NoDistro):
        return False


def _local(path: str) -> Path | None:
    """Путь списка, как его открывает этот процесс (C:\\… в WSL — /mnt/c/…), или None; сетевой путь — None. Ничего
    не открывает."""
    try:
        where = places.form(path.strip())
    except (ValueError, places.NoDistro):
        return None
    if places.network(where):
        return None
    local = places.path_of(where.host, where.value)
    return Path(local) if local else None


def _found(paths: list[str]) -> int:
    """Сколько названных файлов есть на диске: только stat, файл не открывается и не читается."""
    found = 0
    for path in paths:
        local = _local(path)
        try:
            found += bool(local and local.is_file())
        except OSError:
            continue
    return found


def _paths_of_raw(fmt: str, raw: str) -> list[str]:
    reader = {"bibtex": bibtex.read, "ris": ris.read}.get(fmt)
    if reader is None:
        return []
    got = reader(raw)["entries"]
    return list(got[0]["files"]) if got else []


def _import_cards(conn, import_id) -> list[tuple[uuid.UUID, list[str]]]:
    """Новые живые карточки импорта и пути их файлов из исходной записи."""
    rows = conn.execute(
        "SELECT DISTINCT ON (r.atom_id) r.atom_id, raw.format, raw.body FROM atom_revision r "
        "JOIN changeset c ON c.id = r.changeset_id JOIN atom a ON a.id = r.atom_id "
        "JOIN card_raw raw ON raw.atom_id = r.atom_id WHERE c.reason = %s AND r.n = 1 AND a.status = ANY(%s) "
        "ORDER BY r.atom_id, raw.received_at", (f"import:{import_id}", list(_LIVE))).fetchall()
    out = []
    for atom, fmt, raw in rows:
        paths = _paths_of_raw(fmt, raw)
        if paths:
            out.append((atom, paths))
    return out


def _attach(conn, store, atom: uuid.UUID, version, *, agent: str, reason: str) -> bool:
    """Файл становится собственным источником карточки (как «Ещё файл»), пакетом импорта: отмена импорта уводит и его.
    Файл уже у карточки — False."""
    from . import check
    row = conn.execute("SELECT r.n, r.payload FROM atom_current r WHERE r.atom_id = %s", (atom,)).fetchone()
    if row is None:
        return False
    n, payload = row
    sources = payload.get("sources") or []
    if any(str(s.get("object", "")).endswith(str(version.object_id)) and not s.get("quote") for s in sources):
        return False
    body = {k: v for k, v in payload.items() if k != "bib_by"}
    body["sources"] = [*sources, {"object": f"obj:{version.object_id}", "object_version": version.n,
                                  "digest": version.digest}]
    result = check.submit(conn, store, None, [check.Proposal("atom", body, atom, base_revision=n)], agent=agent,
                          reason=reason)
    return result.state == "approved"


def link_files(conn, store, import_id, *, agent: str, forbidden: tuple = ()) -> dict:
    """После «Добавить» каждый файл, названный у новой карточки импорта, проходит правило пути (6.2) и становится
    местом и источником этой карточки; файл не копируется. Файла нет — карточка остаётся «Без файла». Файл, который
    уже держит другая карточка, второй раз не привязывается. Ответ: {linked, missing, count}."""
    from . import held, objects
    if conn.execute("SELECT 1 FROM bib_import WHERE id = %s", (import_id,)).fetchone() is None:
        raise ExchangeError("not_found", "no such import")
    linked = missing = count = 0
    for atom, paths in _import_cards(conn, import_id):
        for path in paths:
            count += 1
            if _remote(path):                       # a network path waits for «Указать» (9.4): not even looked at
                missing += 1
                continue
            try:
                file = places.allowed(path, forbidden=forbidden)
                got = objects.add_file(conn, store, file, agent=agent)
                # A path in a list is only a link. Even a temporary file gets no new held copy.
                if places.counts(file):
                    held.settle(conn, file, got.version.digest, file.name)
            except (places.PathRefused, objects.ObjectError):
                missing += 1
                continue
            other = conn.execute(
                "SELECT 1 FROM atom_current r JOIN atom a ON a.id = r.atom_id JOIN source s ON s.atom_revision_id = "
                "r.id WHERE s.object_id = %s AND s.quote IS NULL AND a.kind = 'document' AND a.id <> %s "
                "AND a.status = ANY(%s) LIMIT 1", (got.version.object_id, atom, list(_LIVE))).fetchone()
            if other is not None:
                continue
            with conn.transaction():
                if _attach(conn, store, atom, got.version, agent=agent, reason=f"import:{import_id}"):
                    if got.version.created and got.version.n == 1:
                        conn.execute("INSERT INTO bib_import_place (import_id, card, place_id) "
                                     "SELECT %s, %s, p.id FROM object_place p JOIN object o ON o.id = p.object_id "
                                     "WHERE p.object_id = %s AND p.added_at = o.created_at AND p.gone_at IS NULL",
                                     (import_id, atom, got.version.object_id))
                    linked += 1
    return {"linked": linked, "missing": missing, "count": count}
