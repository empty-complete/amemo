"""Запись перенесённых заметок в amemo — одна для всех источников (Source из amemo/migrate/__init__.py).

preview(conn, source, agent=…) — отчёт без записи в базу: числа заметок, атомов, папок, тегов, связей и ссылок в
никуда, вложений и их размер, неиспользуемые вложения, что не переносится, заметки, которые не пройдут проверку
(уровень 1 автопроверки — он базу только читает), предупреждения и предлагаемое имя кристалла. Уровни 2–4 в
просмотре не идут: им нужны файлы в хранилище, а просмотр ничего не пишет.

write(conn, store, docs, source, crystal=…, agent=…) — перенос в действующий кристалл:
1. вложения, и те, на которые никто не ссылается (они перечисляются в отчёте): документ из папки человека остаётся
   на месте, его путь — место файла (stays, objects.add_file); картинка и любой файл выгрузки или архива — в
   хранилище копий (objects.store_file). То же содержимое — та же версия;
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
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

import psycopg

from .. import authorship, bundle, check, crystals, drafts, folders, held, notes_md, objects, places
from .. import tags as tags_
from ..check import Proposal, level1
from ..check.report import Report
from . import Note, Source, digest, posix_parent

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
    if note.description:
        out["description"] = {lang: note.description}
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


def pairs(source: Source, accepted: set[str], more: dict | None = None) -> list[tuple[str, str]]:
    """Связи между принятыми заметками: пары путей (откуда, куда) по первому появлению, без повторов — see_also
    симметрична, поэтому A→B и B→A — одна связь, — и без ссылки на себя."""
    seen: set[frozenset] = set()
    out = []
    for note in source.notes:
        if note.path not in accepted:
            continue
        for link in [*note.links, *(more or {}).get(note.path, [])]:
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
    """Запись этой программы: путь заметки, id, import_hash текущей ревизии, источник (import_vault; None —
    перенесена до того, как источник стал записываться), правлена ли в amemo после переноса (последняя ревизия с
    текстом — не от переноса; переименование тега не в счёт), снята ли (deprecated, superseded), номер текущей
    ревизии, папка и away — имя кристалла, куда запись ушла из кристалла переноса (журнал кристаллов: перенос,
    публикация); None — запись лежит в кристалле переноса."""
    path: str
    id: uuid.UUID
    hash: str | None
    vault: str | None
    edited: bool
    retired: bool
    n: int
    folder: str | None
    away: str | None = None


@dataclass(frozen=True)
class Planned:
    """Что будет с заметкой: what (правила — над CLOUD), запись, номер ревизии, которую прочёл план (от неё
    начинается правка), кристалл записи, тело, если оно собрано из текущей записи (заметка с amemo_id; перенесённая
    в источнике заметка, чью запись правили в amemo), прежний путь и папка перенесённой в источнике заметки (moved),
    где лежит ушедшая из кристалла запись (away) и код причины пропуска облачной (cloud, cloud_detached)."""
    what: str
    id: uuid.UUID | None = None
    n: int | None = None
    home: uuid.UUID | None = None
    body: dict | None = None
    old_path: str | None = None
    old_folder: str | None = None
    away: str | None = None
    reason: str | None = None
    kept_text: bool = False                 # body — текущее тело записи без правок текста: пишется как есть


# Что повторный перенос делает с заметкой (одни правила у просмотра и у записи):
# new — новая запись; same — тот же путь и то же содержание (import_hash), какому бы хранилищу ни принадлежала
# запись: пропуск; changed — новая ревизия записи этого хранилища; moved — заметку перенесли или переименовали в
# источнике (одна заметка без пары и одна запись хранилища без заметки с тем же непустым содержанием): новая
# ревизия с новым путём, а запись, правленная в amemo, сохраняет свой текст и теги; elsewhere — новая ревизия записи
# другого кристалла (заметка с amemo_id); edited — запись правили в amemo после переноса (или она сделана в amemo и
# выгружена), а заметка другая: остаётся как есть без overwrite; other — по тому же пути есть запись другого
# хранилища этого кристалла: без replace_other заметка пишется новой записью, с ним заменяет ту; retired — запись
# слита или устарела: пропуск; cloud — запись облачного кристалла: пропуск с причиной; away — запись этого
# хранилища ушла из кристалла (перенос, публикация): пропуск, она лежит там.
CLOUD = "the record belongs to a connected cloud crystal: change it there"
CLOUD_DETACHED = "the record belongs to a disconnected cloud crystal: connect it again to change it"
SKIPPED = {"cloud": CLOUD, "cloud_detached": CLOUD_DETACHED}
EMPTY = digest(b"")                     # содержание пустого файла ничего не доказывает и пар не составляет
_NOTION_ID = re.compile(r"([0-9a-f]{32})(?:\.md)?$", re.I)


def _proves(digest_: str | None) -> bool:
    return bool(digest_) and digest_ != EMPTY


def _key(kind: str, path: str) -> str:
    """Ключ заметки: у Notion — 32-значный id страницы в имени файла, если он есть (путь с названиями родителей
    меняется от того, как прочитана выгрузка), иначе путь."""
    if kind == "notion" and (m := _NOTION_ID.search(PurePosixPath(path).name)):
        return "id:" + m.group(1).lower()
    return path


def _text_reason_sql(record: str, n: str) -> str:
    """SQL: причина пакета последней действующей ревизии записи, что считается текстом. Ревизия человека или агента
    считается всегда (правка любого поля, не только текста). Ревизия переноса не в счёт, когда её payload без
    provenance и attachments тот же, что у действующей ревизии перед ней (отклонённое предложение не в счёт) (перенос заметки в источнике оставляет текст из amemo,
    меняется только путь), — иначе правка в amemo считалась бы текстом источника. Переименование тега
    (authorship.TAG_REPORT) не в счёт. record и n — SQL-выражения из кода."""
    return ("(SELECT x_cs.reason FROM atom_revision x JOIN changeset x_cs ON x_cs.id = x.changeset_id "
            "LEFT JOIN LATERAL (SELECT y.id, y.payload FROM atom_revision y WHERE y.atom_id = x.atom_id "
            "AND y.n < x.n AND y.review_state IN ('none', 'accepted') ORDER BY y.n DESC LIMIT 1) y ON true "
            f"WHERE x.atom_id = {record} AND x.n <= {n} AND (x.n = {n} OR x.review_state IN ('none', 'accepted')) "
            f"AND NOT {authorship.renamed_sql('x_cs')} "
            f"AND NOT (x_cs.reason IS NOT DISTINCT FROM '{REASON}' AND y.id IS NOT NULL "
            "AND x.payload - 'provenance' - 'attachments' = y.payload - 'provenance' - 'attachments') "
            "ORDER BY x.n DESC LIMIT 1)")


def _existing(conn, crystal: uuid.UUID | None, kind: str) -> list[_Match]:
    """Записи программы kind в кристалле crystal и ушедшие из него (crystal_log: перенос, публикация) — с именем
    кристалла, где они лежат."""
    if crystal is None:
        return []
    columns = ("r.payload->'provenance'->>'import_path', a.id, r.payload->'provenance'->>'import_hash', "
               "r.payload->'provenance'->>'import_vault', "
               f"{_text_reason_sql('a.id', 'r.n')} IS DISTINCT FROM %s, "
               "a.status IN ('deprecated', 'superseded'), r.n, a.folder")
    rows = conn.execute(
        f"SELECT {columns}, NULL FROM atom a JOIN atom_current r ON r.atom_id = a.id "
        "WHERE a.crystal = %s AND r.payload->'provenance'->>'import_source' = %s "
        # a record that left: its import identity from its newest revision that still carries it — a published
        # record keeps its own text, but an edit made in the cloud crystal arrives without import fields
        # (amemo.outgoing), and the note must still count as «away», never as new
        f"UNION ALL SELECT {columns}, c.name FROM atom a JOIN crystal c ON c.id = a.crystal "
        "JOIN LATERAL (SELECT x.payload, x.n FROM atom_revision x WHERE x.atom_id = a.id "
        "AND x.payload->'provenance'->>'import_source' = %s ORDER BY x.n DESC LIMIT 1) r ON true "
        "WHERE a.crystal <> %s AND EXISTS (SELECT 1 FROM "
        "crystal_log l WHERE l.atom_id = a.id AND l.action = 'move' AND l.source = %s) ORDER BY 2",
        (REASON, crystal, kind, REASON, kind, crystal, crystal)).fetchall()
    return [_Match(path, atom_id, digest_, vault, edited, retired, n, folder, away)
            for path, atom_id, digest_, vault, edited, retired, n, folder, away in rows if path]


def recognise(source: Source, records: list[_Match]) -> tuple[set[str | None], str | None]:
    """Какие хранилища (import_vault) записей — это хранилище, и под каким именем писать его новые записи. Имя папки
    ничего не доказывает: решают заметки. Хранилище то же, если совпадает хотя бы половина путей меньшего из двух
    наборов, хотя бы у одной заметки то же содержание (по тому же пути или у записи без заметки — её перенесли;
    каждая запись один раз) и либо имя хранилища то же, либо то же содержание хотя бы у половины совпавших заметок;
    без равного содержания — только когда совпали все пути обоих наборов и имя хранилища то же. Содержание пустого
    файла и содержание, общее для нескольких заметок или записей (шаблон), ничего не доказывает. Из нескольких подходящих первым берётся то, где больше заметок с тем же путём
    и содержанием; следующее — только если у него нет общих путей с уже взятыми (два хранилища с одним путём — это
    два хранилища). Признанное хранилище сохраняет имя первого (None — записи до import_vault). Notion и Evernote —
    путь сам называет страницу или блокнот: там всё — этот источник, имя — самой большой группы."""
    groups: dict[str | None, list[_Match]] = {}
    for m in records:
        groups.setdefault(m.vault, []).append(m)
    if not groups:
        return set(), None
    if source.kind != "obsidian":
        return set(groups), max(groups, key=lambda v: (len(groups[v]), v is not None, v or ""))
    mine = {_key(source.kind, n.path): n for n in source.notes}
    # a content that several notes or several records share (a template, an unfilled daily note) proves nothing
    in_notes, in_records = Counter(n.hash for n in source.notes), Counter(m.hash for m in records)
    once = {h for h in in_notes | in_records if _proves(h) and in_notes[h] <= 1 and in_records[h] <= 1}
    scored = []
    for vault, found in groups.items():
        paths: dict[str, _Match] = {}
        for m in sorted(found, key=lambda m: m.retired):
            paths.setdefault(_key(source.kind, m.path), m)
        left: dict[str, int] = {}
        for k, m in paths.items():
            if k not in mine and m.hash in once:
                left[m.hash] = left.get(m.hash, 0) + 1
        common = mine.keys() & paths.keys()
        equal = sum(1 for k in common if mine[k].hash in once and mine[k].hash == paths[k].hash)
        moved = 0
        for k, note in mine.items():
            if k not in paths and note.hash in once and left.get(note.hash):
                left[note.hash] -= 1
                moved += 1
        coinciding = len(common) + moved
        # an equal content and either the same vault name or equal content at half of the coinciding notes;
        # without one equal content only the very same set of paths under the very same name is this vault
        proved = (equal + moved) and (vault == source.name or 2 * (equal + moved) >= coinciding)
        named = set(mine) == set(paths) and vault == source.name
        if coinciding and 2 * coinciding >= min(len(mine), len(paths)) and (proved or named):
            scored.append((equal + moved, len(found), vault, set(paths)))
    scored.sort(key=lambda s: (-s[0], -s[1], s[2] is None, s[2] or ""))
    same: set[str | None] = set()
    taken: set[str] = set()
    keep = None
    for _, _, vault, keys in scored:
        if same and keys & taken:
            continue
        if not same:
            keep = vault
        same.add(vault)
        taken |= keys
    return same, keep


def vault_name(source: Source, records: list[_Match]) -> str | None:
    """import_vault новых записей: у признанного хранилища — его прежнее имя (None — у записей до import_vault:
    оно так и не пишется, и ничего не нумеруется); у непризнанного — имя источника, а если так уже называется
    другое хранилище этого кристалла, — с номером."""
    same, keep = recognise(source, records)
    if same:
        return keep
    names = {m.vault for m in records}
    if source.kind != "obsidian" or source.name not in names:
        return source.name
    n = 2
    while f"{source.name} ({n})" in names:
        n += 1
    return f"{source.name} ({n})"


def _remote(conn, crystal: uuid.UUID | None) -> str | None:
    """Код пропуска записи облачного кристалла (любая строка remote, отключённый тоже: его копию сторож не даёт
    менять): cloud или cloud_detached; None — кристалл не облачный."""
    if crystal is None or conn.execute("SELECT to_regclass('remote')").fetchone()[0] is None:
        return None
    row = conn.execute("SELECT coalesce(sync_state, '') FROM remote WHERE crystal = %s", (crystal,)).fetchone()
    if row is None:
        return None
    return "cloud_detached" if row[0] == "detached" else "cloud"


def _text(value, lang: str) -> str:
    if not isinstance(value, dict):
        return ""
    return str(value.get(lang) or next(iter(value.values()), "") or "")


def _slot(value, lang: str) -> str:
    """Слот, из которого читается текст: lang, если он заполнен, иначе первый заполненный (запись Markdown
    кладёт всё в ru) — туда же пишется новый."""
    if isinstance(value, dict) and not value.get(lang):
        return next((k for k, v in value.items() if v), lang)
    return lang


def _edited(conn, record_id: uuid.UUID, n: int) -> bool:
    """Последнюю ревизию, что правда поменяла текст (_text_reason_sql), записал не перенос."""
    row = conn.execute(f"SELECT {_text_reason_sql('%(id)s::uuid', '%(n)s::int')}",
                       {"id": record_id, "n": n}).fetchone()
    return (row[0] if row else None) != REASON


def renames(conn, record_id: uuid.UUID) -> list[tuple[str, str]]:
    """Переименования тегов, записанные в ревизиях записи (authorship.TAG_REPORT), по порядку."""
    rows = conn.execute(
        "SELECT cs.check_report->>'from', cs.check_report->>'to' FROM atom_revision r "
        "JOIN changeset cs ON cs.id = r.changeset_id WHERE r.atom_id = %s AND cs.report_format = %s "
        "ORDER BY r.n", (record_id, authorship.TAG_REPORT)).fetchall()
    return [(a, b) for a, b in rows if a and b]


def renamed(body: dict, pairs_: list[tuple[str, str]]) -> dict:
    """Тело с переименованиями тегов из pairs_: тег списка в любом написании (сравнение без регистра), #теги
    текста — как у tags.rewrite."""
    for a, b in pairs_:
        if body.get("tags"):
            body = {**body, "tags": [a if isinstance(t, str) and tags_.fold(t) == tags_.fold(a) else t
                                     for t in body["tags"]]}
        body = tags_.rewrite(body, a, b)
    return body


def _incoming_tags(note: Note, shown: str) -> list[str]:
    """Теги заметки по правилу notes_md.import_: теги шапки и #теги текста, которых в тексте записи не было."""
    had = {t.lower() for t in notes_md.body_tags(shown or "")}
    header = note.header_tags if note.header_tags is not None else note.tags
    return notes_md.merge(list(header), [t for t in notes_md.body_tags(note.body) if t.lower() not in had])


def _by_id(conn, note: Note, kind: str, vault: str | None, crystal) -> Planned | None:
    """Заметка с amemo_id (выгружена из amemo). Тот же путь и то же содержание, что записал прошлый перенос, — same.
    Иначе заметка сравнивается с текущей записью, как в notes_md.import_, после переименований тегов, записанных в
    ревизиях записи: теги — по его правилу и без регистра, текст — без пустых строк по краям, из слота, откуда он
    читается; у старой выгрузки без метки текст записи обрезается тем же правилом, а хвост остаётся при записи.
    То же — same; последнюю ревизию с текстом записал не перенос — edited; иначе changed или elsewhere, и правка
    начинается с текущего тела, чтобы источники, значения, коды и «о чём» остались. Записи нет — None."""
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
    provenance = current.get("provenance") or {}
    if provenance.get("import_path") == note.path and note.hash and provenance.get("import_hash") == note.hash:
        return Planned("same", record_id, row["n"], home)
    lang = _lang(note)
    text_slot = _slot(current.get("body") or current.get("description"), lang)
    label_slot = _slot(current.get("label"), lang)
    shown, into = notes_md.shown_text(current, text_slot, note.body)
    tail = ""
    if note.cut == "heading":
        shown, tail = notes_md.split_generated(shown)
    second_slot = _slot(current.get("description"), lang)
    incoming = renamed({"label": {label_slot: note.title}, "body": {text_slot: note.body},
                        "description": {second_slot: note.description or ""},
                        "tags": _incoming_tags(note, shown)}, renames(conn, record_id))
    title, text = incoming["label"][label_slot], incoming["body"][text_slot]
    second = incoming["description"][second_slot]           # «Решили» отклонения; в других заметках его нет
    if second == _text(current.get("description"), second_slot).strip():
        second = ""
    tags = incoming.get("tags") or []
    own = {tags_.fold(t) for t in current.get("tags") or []}
    if (_text(current.get("label"), label_slot).strip() == title.strip() and shown.strip() == text.strip()
            and own == {tags_.fold(t) for t in tags} and not second):
        return Planned("same", record_id, row["n"], home)
    body = dict(into)
    body["label"] = {**(current.get("label") or {}), label_slot: title}
    text = text.strip() + (f"\n\n{tail.strip()}" if tail.strip() else "")
    if text:
        body["body"] = {**(body.get("body") or {}), text_slot: text}
    if second:
        body["description"] = {**(body.get("description") or {}), second_slot: second}
    if tags:
        spelled = {tags_.fold(t): t for t in current.get("tags") or []}
        body["tags"] = list(dict.fromkeys(spelled.get(tags_.fold(t), t) for t in tags))
    else:
        body.pop("tags", None)
    body["provenance"] = {**provenance, "import_source": kind, "import_path": note.path, "import_hash": note.hash}
    if vault is not None:
        body["provenance"]["import_vault"] = vault
    what = "edited" if _edited(conn, record_id, row["n"]) else "changed" if home == crystal else "elsewhere"
    return Planned(what, record_id, row["n"], home, body)


@dataclass
class Plan:
    """План переноса: путь заметки → Planned, имя хранилища для новых записей, записи этого хранилища (и ушедшие
    из кристалла), признанные хранилища и предупреждения плана."""
    notes: dict[str, Planned]
    vault: str | None
    records: list[_Match]
    same: set
    warnings: list[str]

    def __getitem__(self, path: str) -> Planned:
        return self.notes[path]

    def items(self):
        return self.notes.items()

    def used(self) -> set[uuid.UUID]:
        """Записи, которые уже взяла какая-нибудь заметка плана (other — не своя запись)."""
        return {p.id for p in self.notes.values() if p.id is not None and p.what != "other"}

    def missing(self, kind: str, keys: set[str]) -> list[dict]:
        """Записи признанного хранилища в кристалле, чьей заметки больше нет (их не трогают)."""
        used = self.used()
        return [{"path": m.path, "ref": f"atm:{m.id}"} for m in sorted(self.records, key=lambda m: m.path)
                if m.away is None and not m.retired and m.vault in self.same and m.id not in used
                and _key(kind, m.path) not in keys]


def _keeper(conn, notes: list[Note], ref: str, kind: str, vault, crystal) -> Note:
    """Из нескольких заметок с одним amemo_id запись остаётся у нетронутой (её сравнение — same), иначе у той, что
    лежит по сохранённому пути, иначе у заметки с самым коротким путём (копия обычно длиннее: «Записка 1.md»)."""
    for note in notes:
        found = _by_id(conn, note, kind, vault, crystal)
        if found is not None and found.what == "same":
            return note
    stored = _stored_path(conn, ref)
    return next((n for n in notes if n.path == stored), None) or min(notes, key=lambda n: (len(n.path), n.path))


def _moved(conn, m: _Match, note: Note, vault, crystal) -> Planned:
    """Заметку перенесли или переименовали в источнике, и это запись m: новый путь. Запись, правленная в amemo,
    сохраняет свой текст и теги — меняются только путь, хранилище и папка."""
    body = None
    if m.edited:
        row = bundle._current(conn, "atom", {m.id}).get(m.id)
        if row is not None:
            body = dict(row["payload"])
            body["provenance"] = {**(body.get("provenance") or {}), "import_path": note.path}
            if vault is not None:
                body["provenance"]["import_vault"] = vault
    return Planned("moved", m.id, m.n, crystal, body=body, old_path=m.path, old_folder=m.folder,
                   kept_text=body is not None)


def _kin(conn, record_id: uuid.UUID, note: Note) -> bool:
    """Заметка похожа на запись: в ней хотя бы половина непустых строк текста, который в запись последним записал
    перенос."""
    row = conn.execute("SELECT x.payload->'body' FROM atom_revision x JOIN changeset cs ON cs.id = x.changeset_id "
                       "WHERE x.atom_id = %s AND cs.reason = %s ORDER BY x.n DESC LIMIT 1",
                       (record_id, REASON)).fetchone()
    texts = row[0] if row and isinstance(row[0], dict) else {"": row[0]} if row else {}
    wrote = {x.strip() for t in texts.values() if isinstance(t, str) for x in t.splitlines() if x.strip()}
    have = {x.strip() for x in f"{note.body}\n{note.tail}".splitlines() if x.strip()}
    return bool(wrote) and 2 * len(wrote & have) >= len(wrote)


def plan(conn, source: Source, crystal: uuid.UUID | None, existing=None) -> Plan:
    """Что будет с каждой заметкой при переносе source в кристалл crystal (правила — над CLOUD). Без crystal
    (новый кристалл) всё новое, кроме заметок с amemo_id. Порядок: тот же путь и то же содержание — same; затем
    заметки с amemo_id берут свою запись; затем путь записи этого хранилища; затем пара по содержанию (перенос в
    источнике); затем пара по имени файла; затем путь записи другого хранилища. Запись, которую уже взяла одна
    заметка, другой не достаётся."""
    records = existing if existing is not None else _existing(conn, crystal, source.kind)
    same, keep = recognise(source, records)
    vault = vault_name(source, records)
    warnings: list[str] = []
    by_key: dict[str, list[_Match]] = {}
    for m in records:
        if m.away is None or m.vault in same:       # ушедшая запись чужого хранилища к этому не относится
            by_key.setdefault(_key(source.kind, m.path), []).append(m)

    def rank(m: _Match):
        return (m.retired, m.vault not in same, m.vault != keep, m.away is not None)

    def of(m: _Match, what: str) -> Planned:
        if m.away is not None:
            return Planned("away", m.id, away=m.away)
        return Planned("retired" if m.retired else what, m.id, m.n, crystal)

    out: dict[str, Planned] = {}
    taken: set[uuid.UUID] = set()

    def take(note: Note, p: Planned) -> None:
        out[note.path] = p
        if p.id is not None:
            taken.add(p.id)

    # 1. тот же путь и то же содержание — какому бы хранилищу ни принадлежала запись и что бы ни было в шапке
    for note in source.notes:
        equal = sorted((m for m in by_key.get(_key(source.kind, note.path), [])
                        if m.hash and m.hash == note.hash and m.id not in taken), key=rank)
        if equal:
            take(note, of(equal[0], "same"))
    # 2. заметки с amemo_id берут свою запись; у копии с тем же amemo_id id не считается
    by_id: dict[str, list[Note]] = {}
    for note in source.notes:
        if note.amemo_id and note.path not in out:
            by_id.setdefault(note.amemo_id, []).append(note)
    for ref, notes in by_id.items():
        chosen = notes[0] if len(notes) == 1 else _keeper(conn, notes, ref, source.kind, vault, crystal)
        warnings += [f"{n.path}: carries the amemo_id of {chosen.path} ({ref}): written as a note of its own"
                     for n in notes if n is not chosen]
        try:
            own = bundle._ref_uuid(ref)
        except (ValueError, bundle.BundleError):
            own = None
        if any(m.vault in same and m.id != own for m in by_key.get(_key(source.kind, chosen.path), [])):
            continue                    # a copy that has its own record at its path changes that record (step 3)
        found = _by_id(conn, chosen, source.kind, vault, crystal)
        if found is not None and found.id not in taken:
            take(chosen, found)
    # 3. путь — только записи признанного хранилища; путь, который есть лишь у другого хранилища, решается в конце:
    # сначала ищется перенесённая запись своего хранилища (по содержанию, по имени)
    loose: list[Note] = []
    for note in source.notes:
        if note.path in out:
            continue
        ours = sorted((m for m in by_key.get(_key(source.kind, note.path), [])
                       if m.id not in taken and m.vault in same), key=rank)
        if ours:
            take(note, of(ours[0], "edited" if ours[0].edited else "changed"))
        else:
            loose.append(note)
    keys = {_key(source.kind, n.path) for n in source.notes}

    def orphans() -> list[_Match]:
        """Записи признанного хранилища без заметки, которых ещё никто не взял."""
        return [m for m in records if m.vault in same and m.id not in taken and _key(source.kind, m.path) not in keys]

    # 4. перенесённая или переименованная в источнике заметка: ровно одна заметка без пары и ровно одна запись
    # без заметки с тем же непустым содержанием (живая — прежде слитой) — это она
    by_digest: dict[str, list[_Match]] = {}
    for m in orphans():
        if _proves(m.hash):
            by_digest.setdefault(m.hash, []).append(m)
    by_hash: dict[str, list[Note]] = {}
    for note in loose:
        if _proves(note.hash):
            by_hash.setdefault(note.hash, []).append(note)
    for digest_, notes in by_hash.items():
        found = by_digest.get(digest_, [])
        pick = [m for m in found if not m.retired] or found
        if len(notes) != 1 or len(pick) != 1:
            continue
        m, note = pick[0], notes[0]
        take(note, of(m, "moved") if m.away is not None or m.retired else _moved(conn, m, note, vault, crystal))
    # 5. пара по имени файла: имя одно среди оставшихся заметок и среди записей без заметки, и либо содержание то же
    # (пустое тоже, или одно на несколько файлов), либо запись не перенос писал (правлена в amemo, ушла в другой
    # кристалл, слита) и заметка похожа на неё (_kin). Перенесённый и правленный за один раз файл остаётся новой
    # заметкой; README другого проекта — тоже: лишняя запись лучше потерянной заметки.
    rest = [n for n in loose if n.path not in out]
    left = orphans()
    name = lambda path: PurePosixPath(path).name  # noqa: E731
    notes_named = Counter(name(n.path) for n in rest)
    records_named = Counter(name(m.path) for m in left)
    for note in rest:
        if notes_named[name(note.path)] != 1 or records_named[name(note.path)] != 1:
            continue
        m = next(m for m in left if name(m.path) == name(note.path))
        if m.hash == note.hash:
            take(note, of(m, "moved") if m.away is not None or m.retired else _moved(conn, m, note, vault, crystal))
        elif (m.away is not None or m.retired or m.edited) and _kin(conn, m.id, note):
            take(note, of(m, "moved") if m.away is not None or m.retired
                 else Planned("edited", m.id, m.n, crystal, old_path=m.path, old_folder=m.folder))
    # 6. путь, который есть только у другого хранилища
    for note in loose:
        if note.path in out:
            continue
        others = sorted((m for m in by_key.get(_key(source.kind, note.path), [])
                         if m.id not in taken and m.vault not in same and m.away is None), key=rank)
        take(note, Planned("other", others[0].id, others[0].n, crystal) if others else Planned("new"))
    return Plan(out, vault, records, same, warnings)


def _stored_path(conn, ref: str) -> str | None:
    try:
        record_id = bundle._ref_uuid(ref)
    except (ValueError, bundle.BundleError):
        return None
    row = conn.execute("SELECT r.payload->'provenance'->>'import_path' FROM atom_current r WHERE r.atom_id = %s",
                       (record_id,)).fetchone()
    return row[0] if row else None


def holders(conn, source: Source) -> list[dict]:
    """Кристаллы, где уже есть заметки этого источника (по правилам recognise), — по числу заметок, найденных по
    пути или по содержанию (все заметки перенесли в папку — кристалл всё равно предлагается)."""
    keys = {_key(source.kind, note.path) for note in source.notes}
    paths = [note.path for note in source.notes]
    hashes = {note.hash for note in source.notes if _proves(note.hash)}
    if not paths:
        return []
    rows = conn.execute(
        "SELECT DISTINCT a.crystal FROM atom a JOIN atom_current r ON r.atom_id = a.id "
        "JOIN crystal c ON c.id = a.crystal AND c.retired_at IS NULL "
        "WHERE r.payload->'provenance'->>'import_source' = %s AND (r.payload->'provenance'->>'import_path' = ANY(%s) "
        "OR r.payload->'provenance'->>'import_hash' = ANY(%s) OR %s = 'notion')",
        (source.kind, paths, list(hashes), source.kind)).fetchall()
    out = []
    for (crystal,) in rows:
        records = [m for m in _existing(conn, crystal, source.kind) if m.away is None]
        same, _ = recognise(source, records)
        found = sum(1 for m in records
                    if m.vault in same and (_key(source.kind, m.path) in keys or m.hash in hashes))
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


def fresh(note: Note, kind: str, attachments: list[dict] | None = None, vault: str | None = None) -> dict:
    """Тело новой записи: у старой выгрузки amemo, обрезанной по заголовку, отрезанная часть возвращается — лучше
    повторённый список, чем потерянный текст."""
    body = payload(note, kind, attachments, vault=vault)
    if note.cut == "heading" and note.tail:
        lang = next(iter(body["label"]))
        body["body"] = {lang: f"{note.body}\n\n{note.tail}".strip()}
        if tags := notes_md.merge(list(note.tags), note.tail_tags):
            body["tags"] = tags
    return body


def _tail_links(source: Source, planned: Plan) -> dict[str, list]:
    """Ссылки отрезанной части старой выгрузки — у заметок, тело которых пишет fresh() (и с этой частью)."""
    return {n.path: n.tail_links for n in source.notes
            if n.tail_links and not planned[n.path].body
            and planned[n.path].what in ("new", "other", "changed", "moved", "edited")}


def _skip(path: str, p: Planned) -> dict:
    """Пропущенная заметка: код причины (cloud, cloud_detached, away), кристалл записи у away и текст для CLI."""
    if p.what == "away":
        return {"path": path, "code": "away", "crystal": p.away,
                "reason": f"the record lies in the crystal «{p.away}»"}
    code = p.reason or "cloud"
    return {"path": path, "code": code, "reason": SKIPPED.get(code, CLOUD)}


def stays(conn: psycopg.Connection, source: Source, file: Path) -> bool:
    """Файл документного типа из папки человека не копируется (литература, 6.9): он остаётся, где лежит. Копия — если
    место записать нельзя: на сервере команды, при неизвестном имени дистрибутива WSL и во временной папке, когда
    держать байты негде (командная строка)."""
    if not source.in_place or not places.document_type(file) or objects._team_server(conn):
        return False
    try:
        places.form(file)
    except ValueError:
        return False
    return places.counts(file) or held.root() is not None


def preview(conn: psycopg.Connection, source: Source, *, agent: str, crystal=None) -> dict:
    """Отчёт просмотра; в базу ничего не пишет. holders — кристаллы, где уже есть заметки этого источника.
    И для нового кристалла: elsewhere — записи других кристаллов, которые перенос изменит (по кристаллу записи),
    edited — записи, сделанные или правленные в amemo, которые останутся как есть, cloud и away — пропуски с
    кодом причины, same_elsewhere — заметки без изменений, чьи записи лежат в других кристаллах; counts.atoms —
    только то, что ляжет в кристалл переноса. crystal — повторный перенос в действующий кристалл: заметки
    проверяются его видами, into — что будет с каждой заметкой (plan, те же правила, что write)."""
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
        body = p.body or fresh(note, source.kind, vault=planned.vault)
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
    lists = _lists(planned, accepted, crystal_id)
    elsewhere = [path for path, w in plain.items() if w == "elsewhere"]
    present = {path for path, p in planned.items() if p.what == "same"} | accepted
    counts = {"notes": len(source.notes), "atoms": sum(1 for w in plain.values() if w in ("new", "target")),
              "folders": len(found_folders), "tags": len(tags),
              "links": len(pairs(source, present, _tail_links(source, planned))),
              "dangling": len(source.dangling), "files": len(source.attachments),
              "files_size": sum(a.size for a in source.attachments), "unused": len(source.unused),
              "in_place": sum(1 for a in source.attachments if stays(conn, source, a.file)),
              "rejected": len(rejected), "elsewhere": len(elsewhere), "edited": len(lists["edited"]),
              "same_elsewhere": len(lists["same_elsewhere"])}
    out = {"source": source.kind, "name": source.name, "counts": counts,
           "dangling": [{"path": p, "text": t} for p, t in source.dangling[:SAMPLE]],
           "unused": source.unused[:SAMPLE], "unsupported": _unsupported(source), "rejected": rejected,
           "warnings": warnings, "holders": holders(conn, source), "elsewhere_list": elsewhere,
           "edited_list": lists["edited"], "cloud_list": lists["cloud"], "away_list": lists["away"]}
    if crystal_id is not None:
        out["into"] = _against(conn, source, crystal_id, planned, accepted)
    return out


def _lists(planned: Plan, accepted: set[str], crystal) -> dict:
    """Пути по тому, что с ними будет (не прошедшие проверку не считаются: они уйдут в отчёт); same — только
    записи кристалла переноса, same_elsewhere — записи других кристаллов."""
    out: dict[str, list] = {k: [] for k in ("new", "changed", "same", "same_elsewhere", "edited", "other",
                                            "retired", "elsewhere", "moved", "cloud", "away")}
    for path, p in planned.items():
        if p.what in ("cloud", "away"):
            item = _skip(path, p)
            out[p.what].append({k: v for k, v in item.items() if k != "reason" or p.what == "cloud"})
        elif p.what == "same" and p.home is not None and p.home != crystal:
            out["same_elsewhere"].append(path)
        elif p.what in ("same", "retired") or path in accepted:
            out[p.what].append(path)
    return out


def _against(conn, source: Source, crystal: uuid.UUID, planned: Plan, accepted: set[str]) -> dict:
    """Повторный перенос в кристалл crystal: числа и списки путей по plan; changed — и перенесённые в источнике
    (moved); known — источник признан (в кристалле уже есть его хранилище: иначе это первый перенос); links — связи,
    которых в кристалле ещё нет и которые человек не убирал; missing — записи этого хранилища, чьей заметки больше
    нет и которых не взяла ни одна заметка (они не трогаются); foreign — в кристалле есть заметки другого
    хранилища; other_list — пути, которые есть и там, и в источнике; edited_elsewhere_list — правленные в amemo
    записи других кристаллов (с галочкой они меняются там)."""
    name = crystals.require_active(conn, crystal)
    lists = _lists(planned, accepted, crystal)
    edited_elsewhere = [path for path in lists["edited"]
                        if planned[path].home is not None and planned[path].home != crystal]
    keys = {_key(source.kind, note.path) for note in source.notes}
    missing = planned.missing(source.kind, keys)
    foreign = any(m.vault not in planned.same for m in planned.records if m.away is None)
    ids = {path: p.id for path, p in planned.items() if p.id is not None and p.what not in ("retired", "other",
                                                                                              "cloud", "away")}
    present = {path for path, p in planned.items() if p.what == "same"} | accepted
    wanted = pairs(source, present, _tail_links(source, planned))
    known = [(ids[a], ids[b]) for a, b in wanted if a in ids and b in ids]
    held = list(ids.values())
    have, gone = _have_links(conn, held), _gone_links(conn, held)
    links = len(wanted) - sum(1 for a, b in known if frozenset((a, b)) in have or frozenset((a, b)) in gone)
    elsewhere = lists["elsewhere"]
    return {"crystal": {"id": str(crystal), "name": name},
            **{k: len(lists[k]) for k in ("new", "same", "same_elsewhere", "edited", "other", "retired", "moved")},
            "changed": len(lists["changed"]) + len(lists["moved"]), "known": bool(planned.same),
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
          overwrite: bool = False, replace_other: bool = False, previous: int | None = None) -> dict:
    """Перенести source в действующий кристалл crystal (правила — у plan); ответ — итоговый отчёт. overwrite — взять
    текст из источника и для записей, правленных в amemo (edited); replace_other — заменить записи другого
    хранилища с теми же путями (other) вместо новых записей рядом. Каждая правка начинается с ревизии, которую
    прочёл план (base_revision): запись, изменённую в amemo, пока шёл перенос, он не перезаписывает, а оставляет
    и сообщает (kept). Переименования тегов, записанные в ревизиях записи, применяются к тегам источника."""
    crystal = crystals.as_id(crystal)
    name = crystals.require_active(conn, crystal)
    state = {"phase": "files", "done": 0, "total": len(source.attachments) + len(source.notes)}
    if previous is not None:
        state["brought"] = previous

    def tick(phase: str, n: int = 1) -> None:
        """Ход после шага; остановка — между шагами: записанное до неё остаётся, повторный запуск его пропустит."""
        state["phase"] = phase
        state["done"] += n
        if progress is not None:
            progress(dict(state))
        if cancel is not None and cancel.is_set():
            raise Interrupted("the migration was stopped — run it again into the same crystal to continue")

    stored: dict[str, dict] = {}
    in_place = 0
    for item in source.attachments:
        file_name = PurePosixPath(item.path).name
        if stays(conn, source, item.file):
            # its text is read when it is needed: a vault may hold thousands of documents
            version = objects.add_file(conn, store, item.file, agent=agent, text=False, online=True).version
            held.settle(conn, item.file, version.digest, file_name)
            in_place += 1
        else:
            version = objects.store_file(conn, store, item.file, file_name, agent=agent)
        stored[item.path] = {"object": version.ref, "object_version": version.n, "name": file_name}
        tick("files")

    planned = plan(conn, source, crystal)
    # Служба знает число записанных до остановки. Без истории запуска его дают совпадения в этом кристалле.
    if previous is None:
        previous = sum(1 for _, p in planned.items() if p.what == "same" and p.home in (None, crystal))
    state["brought"] = previous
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
            skipped.append(_skip(note.path, p))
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
        record_id = None if goes == "new" else p.id
        tail = note.tail_attachments if not p.body else []
        files = [stored[x] for x in [*note.attachments, *tail] if x in stored]
        body = _attach(p.body, files) if p.body else fresh(note, source.kind, files, vault=planned.vault)
        if record_id is not None and not p.kept_text:  # переименованный в amemo тег не возвращается
            body = renamed(body, renames(conn, record_id))
        if body.get("tags") and not p.kept_text:
            # каждый тег — в написании, которое уже есть в пуле, как при записи из редактора
            body["tags"] = spell(body["tags"])
        folder, warning = place(note)
        if warning:
            warnings.append(warning)
        follows = (p.old_path is not None and p.old_path != note.path
                   and (p.old_folder or None) == (posix_parent(p.old_path) or None))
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
        # Шаги включают вложения, связи и пропуски. При остановке нужны только записанные заметки.
        state["brought"] = previous + counts["atoms"] + counts["revised"]
        tick("notes", len(part))

    wanted = [(ids[a], ids[b]) for a, b in pairs(source, set(ids), _tail_links(source, planned))]
    atoms = list(set(ids.values()))
    have, gone = _have_links(conn, atoms), _gone_links(conn, atoms)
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
    written_tags = {t for note in source.notes if note.path in ids for t in note.tags}
    return {"crystal": {"id": str(crystal), "name": name},
            "counts": {**counts, "notes": len(source.notes), "links": made_links, "files": len(stored),
                       "in_place": in_place, "tags": len(written_tags),
                       "dangling": len(source.dangling), "unused": len(source.unused), "rejected": len(rejected)},
            "rejected": rejected, "unused": source.unused,
            "missing": planned.missing(source.kind, keys),
            "kept": [k["path"] for k in kept], "kept_during": [k["path"] for k in kept if k["why"] == "during"],
            "elsewhere": elsewhere, "skipped": skipped,
            "unsupported": _unsupported(source), "warnings": warnings}
