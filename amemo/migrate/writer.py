"""Запись перенесённых заметок в amemo — одна для всех источников (Source из amemo/migrate/__init__.py).

preview(conn, source, agent=…) — отчёт без записи в базу: числа заметок, атомов, папок, тегов, связей и ссылок в
никуда, вложений и их размер, неиспользуемые вложения, что не переносится, заметки, которые не пройдут проверку
(уровень 1 автопроверки — он базу только читает), предупреждения и предлагаемое имя кристалла. Уровни 2–4 в
просмотре не идут: им нужны файлы в хранилище, а просмотр ничего не пишет.

write(conn, store, docs, source, crystal=…, agent=…) — перенос в действующий кристалл:
1. вложения — в хранилище копий (objects.store_file; то же содержимое — та же версия), и те, на которые никто не
   ссылается (они перечисляются в отчёте);
2. заметки — пачками по BATCH через check.submit с crystal: новые атомы ложатся в кристалл, автор — тот, кто
   переносит. Пачка, отклонённая проверкой, пишется по одной заметке: не прошедшие — в отчёте с причиной и не мешают
   остальным. Новый атом сразу встаёт в папку источника (глубже folders.MAX_DEPTH — в восьмую, с предупреждением);
3. затем связи see_also между атомами (тот же вид, что даёт [[ ]] в редакторе): цель уже существует; связь, которая
   уже есть, не повторяется, на себя — не ставится.

Повторный перенос того же источника в тот же кристалл: заметка находится по provenance.import_path среди атомов
кристалла с тем же import_source и тем же источником import_vault (с amemo_id в шапке — по нему, как в notes_md);
правила — у plan: запись, правленная в amemo после переноса, без overwrite остаётся как есть; заметка другого
хранилища с тем же путём пишется рядом новой записью; слитая и устаревшая — пропускаются. Тот же import_hash — пропуск
(same); другой — новая ревизия (revised); новой — новый атом. Атомы кристалла, чьей заметки в источнике больше нет,
не трогаются и перечисляются в отчёте (missing). Так же продолжается прерванный перенос: записанное пропускается.

В каждой записи — provenance: import_source, import_path, import_hash (sha256 исходного текста), import_created и
import_updated (даты источника, если есть), и что источник добавил сам (Note.origin: import_url, import_author у
Evernote). Системные даты amemo не подделываются. Язык слотов названия и текста —
ru, если в названии или тексте есть кириллица, иначе en."""
from __future__ import annotations

import re
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import PurePosixPath

import psycopg

from .. import authorship, bundle, check, crystals, drafts, folders, notes_md, objects
from .. import tags as tags_
from ..check import Proposal, level1
from ..check.report import Report
from . import Note, Source, posix_parent

BATCH = 50                          # заметок в одной пачке check.submit
LINK_BATCH = 200                    # связей в одной пачке
REL = "see_also"
SAMPLE = 20                         # примеров в списках отчёта (ссылки в никуда, лишние вложения)
REASON = "перенос заметок"
_CYRILLIC = re.compile(r"[Ѐ-ӿ]")


class Interrupted(Exception):
    """Перенос остановлен (служба останавливается): повторный запуск его продолжит."""


def _lang(note: Note) -> str:
    return "ru" if _CYRILLIC.search(note.title) or _CYRILLIC.search(note.body) else "en"


def payload(note: Note, kind: str, attachments: list[dict] | None = None, vault: str | None = None) -> dict:
    """Тело атома заметки: название, «простыми словами» (из шапки, иначе первый абзац, иначе название), текст, теги,
    другие названия, вложения и происхождение."""
    lang = _lang(note)
    plain = notes_md.summary(note.summary or "", note.body, note.title)
    out = {"kind": note.kind or "note", "label": {lang: note.title}, "summary_plain": {lang: plain},
           "basis": "author"}
    if note.body:
        out["body"] = {lang: note.body}
    if note.tags:
        out["tags"] = list(note.tags)
    if note.aliases:
        out["aliases"] = list(note.aliases)
    if attachments:
        out["attachments"] = attachments
    provenance = {**note.origin, "import_source": kind, "import_vault": vault, "import_path": note.path,
                  "import_hash": note.hash, "import_created": note.created, "import_updated": note.updated}
    out["provenance"] = {k: v for k, v in provenance.items() if v is not None}
    return out


def place(note: Note) -> tuple[str | None, str | None]:
    """Папка amemo заметки и предупреждение: глубже восьми уровней — восьмой уровень; путь, который amemo не
    принимает, — без папки."""
    if not note.folder:
        return None, None
    parts = note.folder.split("/")
    warning = None
    if len(parts) > folders.MAX_DEPTH:
        parts = parts[:folders.MAX_DEPTH]
        warning = f"{note.path}: the folder is deeper than {folders.MAX_DEPTH} levels — placed into {'/'.join(parts)}"
    try:
        return folders.check("/".join(parts)), warning
    except folders.FolderError as e:
        return None, f"{note.path}: the folder is not accepted ({e}) — placed without a folder"


def _amemo_record(conn, note: Note) -> tuple[uuid.UUID, str | None] | None:
    """Запись базы по amemo_id шапки (заметка, выгруженная из amemo) и import_hash её текущей ревизии; нет такой —
    None."""
    if not note.amemo_id or not note.amemo_id.startswith(("atm:", "ent:")):
        return None
    try:
        record_id = bundle._ref_uuid(note.amemo_id)
    except (ValueError, bundle.BundleError):
        return None
    row = bundle._current(conn, "atom", {record_id}).get(record_id)
    return None if row is None else (record_id, (row["payload"].get("provenance") or {}).get("import_hash"))


def pairs(source: Source, accepted: set[str]) -> list[tuple[str, str]]:
    """Связи между принятыми заметками: пары путей (откуда, куда) по первому появлению, без повторов — see_also
    симметрична, поэтому A→B и B→A — одна связь, — и без ссылки на себя."""
    seen: set[frozenset] = set()
    out = []
    for note in source.notes:
        if note.path not in accepted:
            continue
        for link in note.links:
            if link.target is None or link.target == note.path or link.target not in accepted:
                continue
            pair = frozenset((note.path, link.target))
            if pair not in seen:
                seen.add(pair)
                out.append((note.path, link.target))
    return out


def _violations(conn, proposal: Proposal, agent: str, crystal=None) -> list[str]:
    report = Report()
    level1.check(conn, [proposal], [], report, agent=agent, crystal=crystal)
    return [f"{i.code}: {i.message}" for i in report.violations()]


def _unsupported(source: Source) -> list[dict]:
    return [{"kind": kind, "count": count} for kind, count in sorted(source.unsupported.items())]


@dataclass(frozen=True)
class _Match:
    """Запись кристалла из этой программы: путь заметки, id, import_hash текущей ревизии, источник (import_vault;
    None — перенесена до того, как источник стал записываться), правлена ли в amemo после переноса (последняя
    ревизия с текстом — не от переноса; переименование тега не в счёт), снята ли (deprecated, superseded), номер
    текущей ревизии и папка."""
    path: str
    id: uuid.UUID
    hash: str | None
    vault: str | None
    edited: bool
    retired: bool
    n: int
    folder: str | None


@dataclass(frozen=True)
class Planned:
    """Что будет с заметкой: what (правила — над CLOUD), запись, номер ревизии, которую прочёл план (от неё
    начинается правка), кристалл записи, тело, если оно собрано из текущей записи (заметка с amemo_id), прежний путь
    перенесённой в источнике заметки (moved) и где лежит запись, ушедшая из кристалла (away)."""
    what: str
    id: uuid.UUID | None = None
    n: int | None = None
    home: uuid.UUID | None = None
    body: dict | None = None
    old_path: str | None = None
    old_folder: str | None = None
    away: str | None = None
    reason: str | None = None


# Что повторный перенос делает с заметкой (одни правила у просмотра и у записи):
# new — новая запись; same — тот же путь и то же содержание (import_hash), какому бы хранилищу ни принадлежала
# запись: пропуск; changed — новая ревизия записи этого хранилища; moved — заметку перенесли или переименовали в
# источнике (одна заметка без пары и одна запись хранилища без заметки с тем же содержанием): новая ревизия с новым
# путём; elsewhere — новая ревизия записи другого кристалла (заметка с amemo_id); edited — запись правили в amemo
# после переноса (или она сделана в amemo и выгружена), а заметка другая: остаётся как есть без overwrite; other —
# по тому же пути есть запись другого хранилища этого кристалла: без replace_other заметка пишется новой записью, с
# ним заменяет ту; retired — запись слита или устарела: пропуск; cloud — запись облачного кристалла: пропуск с
# причиной; away — запись этого хранилища ушла из кристалла (перенос, публикация): пропуск, она лежит там.
CLOUD = "the record belongs to a connected cloud crystal: change it there"
CLOUD_DETACHED = "the record belongs to a disconnected cloud crystal: connect it again to change it"
_NOTION_ID = re.compile(r"([0-9a-f]{32})(?:\.md)?$", re.I)


def _key(kind: str, path: str) -> str:
    """Ключ заметки: у Notion — 32-значный id страницы в имени файла, если он есть (путь с названиями родителей
    меняется от того, как прочитана выгрузка), иначе путь."""
    if kind == "notion" and (m := _NOTION_ID.search(PurePosixPath(path).name)):
        return "id:" + m.group(1).lower()
    return path


def _existing(conn, crystal: uuid.UUID | None, kind: str) -> list[_Match]:
    """Записи кристалла из программы kind."""
    if crystal is None:
        return []
    text = authorship.text_revision_sql("a.id", "r.n")
    rows = conn.execute(
        "SELECT r.payload->'provenance'->>'import_path', a.id, r.payload->'provenance'->>'import_hash', "
        "r.payload->'provenance'->>'import_vault', "
        f"(SELECT x_cs.reason FROM atom_revision x JOIN changeset x_cs ON x_cs.id = x.changeset_id "
        f"WHERE x.id = {text}) IS DISTINCT FROM %s, "
        "a.status IN ('deprecated', 'superseded'), r.n, a.folder "
        "FROM atom a JOIN atom_current r ON r.atom_id = a.id "
        "WHERE a.crystal = %s AND r.payload->'provenance'->>'import_source' = %s ORDER BY a.id",
        (REASON, crystal, kind)).fetchall()
    return [_Match(path, atom_id, digest, vault, edited, retired, n, folder)
            for path, atom_id, digest, vault, edited, retired, n, folder in rows if path]


def recognise(source: Source, records: list[_Match]) -> tuple[set[str | None], str | None]:
    """Какие хранилища кристалла — это хранилище, и под каким именем писать его новые записи. Имя папки ничего не
    доказывает: решают заметки. Хранилище то же, если совпадает хотя бы половина путей меньшего из двух наборов и
    либо у одного совпавшего пути то же содержание, либо совпало не меньше 10 путей; заметка, содержание которой
    есть в хранилище под другим путём (её перенесли), тоже совпадает. Признанное хранилище сохраняет своё имя
    (самой большой группы); Notion и Evernote — путь сам называет страницу или блокнот: там всё — этот источник."""
    groups: dict[str | None, list[_Match]] = {}
    for m in records:
        groups.setdefault(m.vault, []).append(m)
    if source.kind != "obsidian":
        return set(groups), None
    mine = {_key(source.kind, n.path): n for n in source.notes}
    same: set[str | None] = set()
    for vault, found in groups.items():
        paths = {_key(source.kind, m.path): m for m in found}
        hashes = {m.hash for m in found if m.hash}
        common = mine.keys() & paths.keys()
        moved = {k for k, n in mine.items() if k not in paths and n.hash and n.hash in hashes}
        coinciding = len(common) + len(moved)
        equal = any(mine[k].hash and mine[k].hash == paths[k].hash for k in common) or bool(moved)
        if coinciding and 2 * coinciding >= min(len(mine), len(paths)) and (equal or coinciding >= 10):
            same.add(vault)
    if not same:
        return same, None
    keep = max(same, key=lambda v: (len(groups[v]), v is not None, v or ""))
    return same, keep


def vault_name(source: Source, records: list[_Match]) -> str:
    """import_vault новых записей: у признанного хранилища — его прежнее имя; у непризнанного — имя источника,
    а если так уже называется другое хранилище этого кристалла, — с номером."""
    same, keep = recognise(source, records)
    if keep is not None:
        return keep
    names = {m.vault for m in records}
    if source.kind != "obsidian" or source.name not in names:
        return source.name
    n = 2
    while f"{source.name} ({n})" in names:
        n += 1
    return f"{source.name} ({n})"


def _remote(conn, crystal: uuid.UUID | None) -> str | None:
    """Причина пропуска записи облачного кристалла (любая строка remote, отключённый тоже: его копию сторож не
    даёт менять) или None."""
    if crystal is None or conn.execute("SELECT to_regclass('remote')").fetchone()[0] is None:
        return None
    row = conn.execute("SELECT coalesce(sync_state, '') FROM remote WHERE crystal = %s", (crystal,)).fetchone()
    if row is None:
        return None
    return CLOUD_DETACHED if row[0] == "detached" else CLOUD


def _text(value, lang: str) -> str:
    if not isinstance(value, dict):
        return ""
    return str(value.get(lang) or next(iter(value.values()), "") or "")


def _edited(conn, record_id: uuid.UUID, n: int) -> bool:
    """Последнюю ревизию с текстом (переименование тега не в счёт) записал не перенос."""
    text = authorship.text_revision_sql("%s::uuid", "%s::int")
    row = conn.execute(f"SELECT x_cs.reason FROM atom_revision x JOIN changeset x_cs ON x_cs.id = x.changeset_id "
                       f"WHERE x.id = {text}", (record_id, n)).fetchone()
    return (row[0] if row else None) != REASON


def renames(conn, record_id: uuid.UUID) -> list[tuple[str, str]]:
    """Переименования тегов, записанные в ревизиях записи (authorship.TAG_REPORT), по порядку."""
    rows = conn.execute(
        "SELECT cs.check_report->>'from', cs.check_report->>'to' FROM atom_revision r "
        "JOIN changeset cs ON cs.id = r.changeset_id WHERE r.atom_id = %s AND cs.check_report->>'format' = %s "
        "ORDER BY r.n", (record_id, authorship.TAG_REPORT)).fetchall()
    return [(a, b) for a, b in rows if a and b]


def _incoming_tags(note: Note, shown: str) -> list[str]:
    """Теги заметки по правилу notes_md.import_: теги шапки и #теги текста, которых в тексте записи не было."""
    had = {t.lower() for t in notes_md.body_tags(shown or "")}
    header = note.header_tags if note.header_tags is not None else note.tags
    return notes_md.merge(list(header), [t for t in notes_md.body_tags(note.body) if t.lower() not in had])


def _by_id(conn, note: Note, kind: str, vault: str, crystal) -> Planned | None:
    """Заметка с amemo_id (выгружена из amemo): сравнивается с текущей записью, как в notes_md.import_ (теги — по
    его правилу, текст — без пустых строк по краям; у старой выгрузки без метки текст записи обрезается тем же
    правилом, а хвост остаётся при записи). То же — same; последнюю ревизию с текстом записал не перенос —
    edited; иначе changed или elsewhere, и правка начинается с текущего тела, чтобы источники, значения, коды и
    «о чём» остались. Записи нет — None (заметка ищется по пути)."""
    if not note.amemo_id or not note.amemo_id.startswith(("atm:", "ent:")):
        return None
    try:
        record_id = bundle._ref_uuid(note.amemo_id)
    except (ValueError, bundle.BundleError):
        return None
    row = bundle._current(conn, "atom", {record_id}).get(record_id)
    if row is None:
        return None
    home, retired = conn.execute("SELECT crystal, status IN ('deprecated', 'superseded') FROM atom WHERE id = %s",
                                 (record_id,)).fetchone()
    if retired:
        return Planned("retired", record_id, home=home)
    if (why := _remote(conn, home)) is not None:
        return Planned("cloud", record_id, home=home, reason=why)
    current = dict(row["payload"])
    lang = _lang(note)
    shown = _text(current.get("body"), lang) or _text(current.get("description"), lang)
    tail = ""
    if note.cut == "heading":
        shown, tail = notes_md.split_generated(shown)
    own = {t.lower() for t in current.get("tags") or []}
    tags = _incoming_tags(note, shown)
    if (_text(current.get("label"), lang).strip() == note.title.strip() and shown.strip() == note.body.strip()
            and own == {t.lower() for t in tags}):
        return Planned("same", record_id, row["n"], home)
    body = dict(current)
    body["label"] = {**(current.get("label") or {}), lang: note.title}
    text = note.body.strip() + (f"\n\n{tail.strip()}" if tail.strip() else "")
    if text:
        body["body"] = {**(current.get("body") or {}), lang: text}
    if tags:
        spelled = {t.lower(): t for t in current.get("tags") or []}
        body["tags"] = [spelled.get(t.lower(), t) for t in tags]
    else:
        body.pop("tags", None)
    provenance = current.get("provenance") or {}
    body["provenance"] = {**provenance, "import_source": kind, "import_vault": vault, "import_path": note.path,
                          "import_hash": note.hash}
    what = "edited" if _edited(conn, record_id, row["n"]) else "changed" if home == crystal else "elsewhere"
    return Planned(what, record_id, row["n"], home, body)


@dataclass
class Plan:
    """План переноса: путь заметки → Planned, имя хранилища для новых записей, записи этого хранилища в
    кристалле и предупреждения плана."""
    notes: dict[str, Planned]
    vault: str
    records: list[_Match]
    same: set
    warnings: list[str]

    def __getitem__(self, path: str) -> Planned:
        return self.notes[path]

    def items(self):
        return self.notes.items()


def plan(conn, source: Source, crystal: uuid.UUID | None, existing=None) -> Plan:
    """Что будет с каждой заметкой при переносе source в кристалл crystal (правила — над CLOUD). Без crystal
    (новый кристалл) всё новое, кроме заметок с amemo_id."""
    records = existing if existing is not None else _existing(conn, crystal, source.kind)
    same, keep = recognise(source, records)
    vault = vault_name(source, records)
    warnings: list[str] = []
    by_key: dict[str, list[_Match]] = {}
    for m in records:
        by_key.setdefault(_key(source.kind, m.path), []).append(m)
    # одна запись — у одной заметки: у копии с тем же amemo_id (копия в Obsidian) id не считается
    by_id: dict[str, list[Note]] = {}
    for note in source.notes:
        if note.amemo_id:
            by_id.setdefault(note.amemo_id, []).append(note)
    keepers = {notes[0].path for notes in by_id.values() if len(notes) == 1}
    for ref, notes in by_id.items():
        if len(notes) < 2:
            continue
        stored = _stored_path(conn, ref)
        chosen = next((n for n in notes if n.path == stored), None) or notes[0]
        keepers.add(chosen.path)
        warnings += [f"{n.path}: carries the amemo_id of {chosen.path} ({ref}): written as a note of its own"
                     for n in notes if n is not chosen]
    out: dict[str, Planned] = {}
    loose: list[Note] = []
    for note in source.notes:
        if note.path in keepers:
            found = _by_id(conn, note, source.kind, vault, crystal)
            if found is not None:
                out[note.path] = found
                continue
        candidates = by_key.get(_key(source.kind, note.path), [])
        equal = next((m for m in candidates if m.hash and m.hash == note.hash), None)
        if equal is not None:                  # тот же путь и то же содержание — какому бы хранилищу ни принадлежала
            out[note.path] = Planned("retired" if equal.retired else "same", equal.id, equal.n, crystal)
            continue
        ours = sorted((m for m in candidates if m.vault in same), key=lambda m: m.vault != keep)
        if ours:
            m = ours[0]
            out[note.path] = Planned("retired" if m.retired else "edited" if m.edited else "changed", m.id, m.n,
                                     crystal)
        elif candidates:
            out[note.path] = Planned("other", candidates[0].id, candidates[0].n, crystal)
        else:
            loose.append(note)
    # перенесённая или переименованная в источнике заметка: ровно одна заметка без пары и ровно одна запись
    # хранилища без заметки с тем же содержанием — это она
    taken = {p.id for p in out.values() if p.id is not None}
    keys = {_key(source.kind, n.path) for n in source.notes}
    orphans: dict[str, list[_Match]] = {}
    for m in records:
        if m.vault in same and not m.retired and m.hash and m.id not in taken \
                and _key(source.kind, m.path) not in keys:
            orphans.setdefault(m.hash, []).append(m)
    by_hash: dict[str, list[Note]] = {}
    for note in loose:
        if note.hash:
            by_hash.setdefault(note.hash, []).append(note)
    for digest, notes in by_hash.items():
        found = orphans.get(digest, [])
        if len(notes) == 1 and len(found) == 1:
            m = found[0]
            out[notes[0].path] = Planned("moved", m.id, m.n, crystal, old_path=m.path, old_folder=m.folder)
    # запись этого хранилища, ушедшая из кристалла (перенос, публикация), снова не пишется
    rest = [n for n in loose if n.path not in out]
    for note, (record_id, where) in _gone_elsewhere(conn, source, crystal, rest).items():
        out[note] = Planned("away", record_id, away=where)
    for note in rest:
        out.setdefault(note.path, Planned("new"))
    return Plan(out, vault, records, same, warnings)


def _stored_path(conn, ref: str) -> str | None:
    try:
        record_id = bundle._ref_uuid(ref)
    except (ValueError, bundle.BundleError):
        return None
    row = conn.execute("SELECT r.payload->'provenance'->>'import_path' FROM atom_current r WHERE r.atom_id = %s",
                       (record_id,)).fetchone()
    return row[0] if row else None


def _gone_elsewhere(conn, source: Source, crystal, notes: list[Note]) -> dict[str, tuple[uuid.UUID, str]]:
    """Записи этого источника, которые журнал кристаллов показывает перенесёнными из crystal в другой кристалл
    (и публикацией): путь заметки → (id, имя кристалла, где запись лежит)."""
    if crystal is None or not notes:
        return {}
    rows = conn.execute(
        "SELECT r.payload->'provenance'->>'import_path', a.id, c.name FROM atom a "
        "JOIN atom_current r ON r.atom_id = a.id JOIN crystal c ON c.id = a.crystal "
        "WHERE a.crystal <> %s AND r.payload->'provenance'->>'import_source' = %s "
        "AND r.payload->'provenance'->>'import_path' = ANY(%s) "
        "AND EXISTS (SELECT 1 FROM crystal_log l WHERE l.atom_id = a.id AND l.action = 'move' AND l.source = %s)",
        (crystal, source.kind, [n.path for n in notes], crystal)).fetchall()
    return {path: (atom_id, name) for path, atom_id, name in rows}


def holders(conn, source: Source) -> list[dict]:
    """Кристаллы, где уже есть заметки этого источника (по правилам recognise), — по числу совпавших заметок:
    повторный перенос предлагает их."""
    keys = {_key(source.kind, note.path) for note in source.notes}
    paths = [note.path for note in source.notes]
    hashes = [note.hash for note in source.notes if note.hash]
    if not paths:
        return []
    rows = conn.execute(
        "SELECT DISTINCT a.crystal FROM atom a JOIN atom_current r ON r.atom_id = a.id "
        "JOIN crystal c ON c.id = a.crystal AND c.retired_at IS NULL "
        "WHERE r.payload->'provenance'->>'import_source' = %s AND (r.payload->'provenance'->>'import_path' = ANY(%s) "
        "OR r.payload->'provenance'->>'import_hash' = ANY(%s) OR %s = 'notion')",
        (source.kind, paths, hashes, source.kind)).fetchall()
    out = []
    for (crystal,) in rows:
        records = _existing(conn, crystal, source.kind)
        same, _ = recognise(source, records)
        found = sum(1 for m in records if m.vault in same and _key(source.kind, m.path) in keys)
        if found:
            name = conn.execute("SELECT name FROM crystal WHERE id = %s", (crystal,)).fetchone()[0]
            out.append({"id": str(crystal), "name": name, "notes": found})
    return sorted(out, key=lambda h: (-h["notes"], h["name"]))[:10]


def _gone_links(conn, ids: list[uuid.UUID]) -> set[frozenset]:
    """Пары записей, связь которых убрал человек (see_also, выведенная из оборота его пакетом) или запретил
    (link_veto): повторный перенос их не возвращает. Связь, которую вывела из оборота сама программа (машинная
    связь старой ревизии), не в счёт."""
    if not ids:
        return set()
    rows = conn.execute(
        "SELECT l.src_atom, l.dst_atom FROM link l JOIN changeset cs ON cs.id = l.retired_by "
        "WHERE l.rel = %s AND l.retired_at IS NOT NULL AND starts_with(cs.agent, 'person:') "
        "AND l.src_atom = ANY(%s::uuid[]) AND l.dst_atom = ANY(%s::uuid[]) "
        "UNION SELECT a_atom, b_atom FROM link_veto WHERE rel = %s AND lifted_at IS NULL "
        "AND a_atom = ANY(%s::uuid[]) AND b_atom = ANY(%s::uuid[])",
        (REL, ids, ids, REL, ids, ids)).fetchall()
    return {frozenset(r) for r in rows}


def _have_links(conn, ids: list[uuid.UUID]) -> set[frozenset]:
    if not ids:
        return set()
    return {frozenset(row) for row in conn.execute(
        "SELECT src_atom, dst_atom FROM link WHERE rel = %s AND retired_at IS NULL "
        "AND src_atom = ANY(%s::uuid[]) AND dst_atom = ANY(%s::uuid[])", (REL, ids, ids)).fetchall()}


def written(p: Planned, *, crystal, overwrite: bool, replace_other: bool) -> str | None:
    """Что запуск сделает с заметкой: new (новая запись в кристалле), target (новая ревизия записи кристалла),
    elsewhere (новая ревизия записи другого кристалла), kept (запись правлена в amemo и остаётся) или None
    (пропуск: same, retired, cloud, away)."""
    if p.what == "new" or (p.what == "other" and not replace_other):
        return "new"
    if p.what == "edited" and not overwrite:
        return "kept"
    if p.what in ("changed", "moved", "elsewhere", "edited", "other"):
        return "target" if p.home == crystal or p.home is None else "elsewhere"
    return None


def preview(conn: psycopg.Connection, source: Source, *, agent: str, crystal=None) -> dict:
    """Отчёт просмотра; в базу ничего не пишет. holders — кристаллы, где уже есть заметки этого источника.
    И для нового кристалла: elsewhere — записи других кристаллов, которые перенос изменит (по кристаллу записи),
    edited — записи, сделанные или правленные в amemo, которые останутся как есть, cloud и away — пропуски с
    причиной; counts.atoms — только то, что ляжет в кристалл переноса. crystal — повторный перенос в действующий
    кристалл: заметки проверяются его видами, into — что будет с каждой заметкой (plan, те же правила, что write)."""
    crystal_id = crystals.as_id(crystal) if crystal is not None else None
    planned = plan(conn, source, crystal_id)
    rejected: list[dict] = []
    accepted: set[str] = set()
    warnings = list(source.warnings) + planned.warnings
    found_folders: set[str] = set()
    tags: set[str] = set()
    for note in source.notes:
        p = planned[note.path]
        if p.what in ("same", "retired", "cloud", "away"):
            continue                           # не пишется: проверять нечего
        body = p.body or payload(note, source.kind, vault=planned.vault)
        record = None if p.what in ("new", "other") else p.id
        problems = _violations(conn, Proposal("atom", body, record), agent, crystal_id)
        if problems:
            rejected.append({"path": note.path, "reason": "; ".join(problems)})
            continue
        accepted.add(note.path)
        tags.update(note.tags)
        folder, warning = place(note)
        if folder and p.what in ("new", "other"):
            found_folders.add(folder)
        if warning:
            warnings.append(warning)
    plain = {path: written(planned[path], crystal=crystal_id, overwrite=False, replace_other=False)
             for path in accepted}
    lists = _lists(planned, accepted)
    elsewhere = [path for path, w in plain.items() if w == "elsewhere"]
    present = {path for path, p in planned.items() if p.what == "same"} | accepted
    counts = {"notes": len(source.notes), "atoms": sum(1 for w in plain.values() if w in ("new", "target")),
              "folders": len(found_folders), "tags": len(tags), "links": len(pairs(source, present)),
              "dangling": len(source.dangling), "files": len(source.attachments),
              "files_size": sum(a.size for a in source.attachments), "unused": len(source.unused),
              "rejected": len(rejected), "elsewhere": len(elsewhere),
              "edited": len(lists["edited"]),
              "same_elsewhere": sum(1 for p in planned.notes.values()
                                    if p.what == "same" and p.home is not None and p.home != crystal_id)}
    out = {"source": source.kind, "name": source.name, "counts": counts,
           "dangling": [{"path": p, "text": t} for p, t in source.dangling[:SAMPLE]],
           "unused": source.unused[:SAMPLE], "unsupported": _unsupported(source), "rejected": rejected,
           "warnings": warnings, "holders": holders(conn, source), "elsewhere_list": elsewhere,
           "edited_list": lists["edited"], "cloud_list": lists["cloud"], "away_list": lists["away"]}
    if crystal_id is not None:
        out["into"] = _against(conn, source, crystal_id, planned, accepted)
    return out


def _lists(planned: Plan, accepted: set[str]) -> dict:
    """Пути по тому, что с ними будет (не прошедшие проверку не считаются: они уйдут в отчёт)."""
    out: dict[str, list] = {k: [] for k in ("new", "changed", "same", "edited", "other", "retired", "elsewhere",
                                            "moved", "cloud", "away")}
    for path, p in planned.items():
        if p.what == "cloud":
            out["cloud"].append({"path": path, "reason": p.reason or CLOUD})
        elif p.what == "away":
            out["away"].append({"path": path, "crystal": p.away})
        elif p.what in ("same", "retired") or path in accepted:
            out[p.what].append(path)
    return out


def _against(conn, source: Source, crystal: uuid.UUID, planned: Plan, accepted: set[str]) -> dict:
    """Повторный перенос в кристалл crystal: числа и списки путей по plan; links — связи, которых в кристалле ещё
    нет и которые человек не убирал; missing — записи этого хранилища, чьей заметки больше нет (они не трогаются;
    снятые и перенесённые в источнике не считаются); foreign — в кристалле есть заметки другого хранилища;
    other_list — пути, которые есть и там, и в источнике; edited_elsewhere_list — правленные в amemo записи других
    кристаллов (с галочкой они меняются там)."""
    name = crystals.require_active(conn, crystal)
    lists = _lists(planned, accepted)
    edited_elsewhere = [path for path in lists["edited"]
                        if planned[path].home is not None and planned[path].home != crystal]
    keys = {_key(source.kind, note.path) for note in source.notes}
    moved = {p.id for p in planned.notes.values() if p.what == "moved"}
    missing = [{"path": m.path, "ref": f"atm:{m.id}"} for m in sorted(planned.records, key=lambda m: m.path)
               if _key(source.kind, m.path) not in keys and not m.retired and m.vault in planned.same
               and m.id not in moved]
    foreign = any(m.vault not in planned.same for m in planned.records)
    ids = {path: p.id for path, p in planned.items() if p.id is not None and p.what not in ("retired", "other",
                                                                                              "cloud", "away")}
    present = {path for path, p in planned.items() if p.what == "same"} | accepted
    wanted = pairs(source, present)
    known = [(ids[a], ids[b]) for a, b in wanted if a in ids and b in ids]
    held = list(ids.values())
    have, gone = _have_links(conn, held), _gone_links(conn, held)
    links = len(wanted) - sum(1 for a, b in known if frozenset((a, b)) in have or frozenset((a, b)) in gone)
    elsewhere = lists["elsewhere"]
    return {"crystal": {"id": str(crystal), "name": name},
            **{k: len(lists[k]) for k in ("new", "changed", "same", "edited", "other", "retired", "moved")},
            "elsewhere": len(elsewhere), "cloud": len(lists["cloud"]), "away": len(lists["away"]),
            "links": links, "missing": len(missing), "missing_list": missing,
            "changed_list": lists["changed"] + lists["moved"], "edited_list": lists["edited"],
            "edited_elsewhere_list": edited_elsewhere, "other_list": lists["other"], "elsewhere_list": elsewhere,
            "cloud_list": lists["cloud"], "away_list": lists["away"], "foreign": foreign}


def _reason(made: check.Submitted) -> str:
    return "; ".join(f"{i.get('where', '')}: {i.get('message', i.get('code', ''))}"
                     for i in (made.report.get("issues") or []) if i.get("severity") == "violation")


STALE = "revision_stale"


def _submit(conn, store, docs, proposals: list[Proposal], links: list[dict], *, agent: str,
            crystal: uuid.UUID) -> list[uuid.UUID | str]:
    """Пачка через проверку: по предложению — id записи или причина отказа (STALE — запись изменили, пока шёл
    перенос). Отклонённая пачка из нескольких — по одному предложению (связи — по одной связи)."""
    made = check.submit(conn, store, docs, proposals, links, agent=agent, reason=REASON, crystal=crystal)
    if made.state == "approved":
        return [rec["record_id"] for rec in made.records] if proposals else ["" for _ in links]
    if len(proposals) + len(links) == 1:
        codes = {i.get("code") for i in (made.report.get("issues") or []) if i.get("severity") == "violation"}
        return [STALE if STALE in codes else _reason(made) or "rejected by the check"]
    if proposals:
        return [_submit(conn, store, docs, [p], [], agent=agent, crystal=crystal)[0] for p in proposals]
    return [_submit(conn, store, docs, [], [lk], agent=agent, crystal=crystal)[0] for lk in links]


def _attach(body: dict, files: list[dict]) -> dict:
    """Вложения заметки — к телу, собранному из текущей записи (заметка с amemo_id): без повторов."""
    if not files:
        return body
    have = {(a.get("object"), a.get("object_version")) for a in body.get("attachments") or []}
    extra = [f for f in files if (f["object"], f["object_version"]) not in have]
    return {**body, "attachments": [*(body.get("attachments") or []), *extra]} if extra else body


def write(conn: psycopg.Connection, store, docs, source: Source, *, crystal, agent: str,
          progress: Callable[[dict], None] | None = None, cancel: threading.Event | None = None,
          overwrite: bool = False, replace_other: bool = False) -> dict:
    """Перенести source в действующий кристалл crystal (правила — у plan); ответ — итоговый отчёт. overwrite — взять
    текст из источника и для записей, правленных в amemo (edited); replace_other — заменить записи другого
    хранилища с теми же путями (other) вместо новых записей рядом. Каждая правка начинается с ревизии, которую
    прочёл план (base_revision): запись, изменённую в amemo, пока шёл перенос, он не перезаписывает, а оставляет
    и сообщает (kept). Переименования тегов, записанные в ревизиях записи, применяются к тегам источника."""
    crystal = crystals.as_id(crystal)
    name = crystals.require_active(conn, crystal)
    state = {"phase": "files", "done": 0, "total": len(source.attachments) + len(source.notes)}

    def tick(phase: str, n: int = 1) -> None:
        """Ход после шага; остановка — между шагами: записанное до неё остаётся, повторный запуск его пропустит."""
        state["phase"] = phase
        state["done"] += n
        if progress is not None:
            progress(dict(state))
        if cancel is not None and cancel.is_set():
            raise Interrupted("the migration was stopped — run it again into the same crystal to continue")

    stored: dict[str, dict] = {}
    for item in source.attachments:
        version = objects.store_file(conn, store, item.file, PurePosixPath(item.path).name, agent=agent)
        stored[item.path] = {"object": version.ref, "object_version": version.n,
                             "name": PurePosixPath(item.path).name}
        tick("files")

    planned = plan(conn, source, crystal)
    ids: dict[str, uuid.UUID] = {}
    counts = {"atoms": 0, "revised": 0, "same": 0, "kept": 0, "retired": 0, "elsewhere": 0, "same_elsewhere": 0}
    kept: list[dict] = []
    elsewhere: list[str] = []
    skipped: list[dict] = []
    rejected: list[dict] = []
    warnings = list(source.warnings) + planned.warnings
    todo: list[tuple[Note, Proposal, str | None, str, Planned]] = []
    spell = drafts.Speller(conn)                # одно написание тега на весь запуск: из пула, иначе первое
    for note in source.notes:
        p = planned[note.path]
        goes = written(p, crystal=crystal, overwrite=overwrite, replace_other=replace_other)
        if p.what == "retired":                # слита или устарела: заметка не пишется и связей не даёт
            counts["retired"] += 1
        elif p.what in ("cloud", "away"):
            skipped.append({"path": note.path, "reason": p.reason or CLOUD} if p.what == "cloud"
                           else {"path": note.path, "reason": f"the record lies in the crystal «{p.away}»"})
        elif p.what == "same":
            ids[note.path] = p.id
            counts["same_elsewhere" if p.home is not None and p.home != crystal else "same"] += 1
        elif goes == "kept":
            ids[note.path] = p.id
            counts["kept"] += 1
            kept.append({"path": note.path, "why": "edited"})
        if goes in (None, "kept"):
            tick("notes")
            continue
        files = [stored[x] for x in note.attachments if x in stored]
        body = _attach(p.body, files) if p.body else payload(note, source.kind, files, vault=planned.vault)
        record_id = None if goes == "new" else p.id
        if record_id is not None:
            for a, b in renames(conn, record_id):      # переименованный в amemo тег не возвращается
                body = tags_.rewrite(body, a, b)
        if body.get("tags"):
            # каждый тег — в написании, которое уже есть в пуле, как при записи из редактора
            body["tags"] = spell(body["tags"])
        folder, warning = place(note)
        if warning:
            warnings.append(warning)
        follows = p.what == "moved" and (p.old_folder or None) == (posix_parent(p.old_path or "") or None)
        # новая запись — в папку заметки; перенесённая в источнике — следом, если лежала в папке прежнего пути
        target_folder = folder if record_id is None or follows else None
        base = p.n if record_id is not None else None
        todo.append((note, Proposal("atom", body, record_id, base_revision=base), target_folder, goes,
                     p if follows else None))
    for start in range(0, len(todo), BATCH):
        part = todo[start:start + BATCH]
        results = _submit(conn, store, docs, [x[1] for x in part], [], agent=agent, crystal=crystal)
        placed: dict[str | None, list[str]] = {}
        for (note, proposal, folder, goes, p), result in zip(part, results):
            if isinstance(result, uuid.UUID):
                ids[note.path] = result
                if goes == "new":
                    counts["atoms"] += 1
                elif goes == "elsewhere":
                    counts["elsewhere"] += 1
                    elsewhere.append(note.path)
                else:
                    counts["revised"] += 1
                if folder is not None or p is not None:
                    placed.setdefault(folder, []).append(f"atm:{result}")
            elif result == STALE:              # запись изменили в amemo, пока шёл перенос: она остаётся
                ids[note.path] = proposal.record_id
                counts["kept"] += 1
                kept.append({"path": note.path, "why": "during"})
            else:
                rejected.append({"path": note.path, "reason": result})
        for folder, refs in placed.items():
            folders.move_many(conn, refs, folder, agent=agent)
        tick("notes", len(part))

    wanted = [(ids[a], ids[b]) for a, b in pairs(source, set(ids))]
    held = list(set(ids.values()))
    have, gone = _have_links(conn, held), _gone_links(conn, held)
    links = [{"rel": REL, "src": f"atm:{a}", "dst": f"atm:{b}"} for a, b in wanted
             if frozenset((a, b)) not in have and frozenset((a, b)) not in gone]
    made_links = 0
    state["total"] += len(links)
    for start in range(0, len(links), LINK_BATCH):
        part = links[start:start + LINK_BATCH]
        results = _submit(conn, store, docs, [], part, agent=agent, crystal=crystal)
        for link, result in zip(part, results):
            if result == "":
                made_links += 1
            else:
                warnings.append(f"{link['src']} → {link['dst']}: the link is not written: {result}")
        tick("links", len(part))

    keys = {_key(source.kind, note.path) for note in source.notes}
    moved = {p.id for p in planned.notes.values() if p.what == "moved"}
    written_tags = {t for note in source.notes if note.path in ids for t in note.tags}
    return {"crystal": {"id": str(crystal), "name": name},
            "counts": {**counts, "links": made_links, "files": len(stored), "tags": len(written_tags),
                       "dangling": len(source.dangling), "unused": len(source.unused), "rejected": len(rejected)},
            "rejected": rejected, "unused": source.unused,
            "missing": [{"path": m.path, "ref": f"atm:{m.id}"} for m in sorted(planned.records, key=lambda m: m.path)
                        if _key(source.kind, m.path) not in keys and not m.retired and m.vault in planned.same
                        and m.id not in moved],
            "kept": [k["path"] for k in kept], "kept_during": [k["path"] for k in kept if k["why"] == "during"],
            "elsewhere": elsewhere, "skipped": skipped,
            "unsupported": _unsupported(source), "warnings": warnings}
