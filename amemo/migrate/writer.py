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

from .. import bundle, check, crystals, drafts, folders, notes_md, objects
from ..check import Proposal, level1
from ..check.report import Report
from . import Note, Source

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
    """Запись кристалла из этой программы: id, import_hash текущей ревизии, источник (import_vault; None — перенесена
    до того, как источник стал записываться), правлена ли после переноса (текущая ревизия — не от переноса), снята
    ли (deprecated, superseded) и номер текущей ревизии."""
    id: uuid.UUID
    hash: str | None
    vault: str | None
    edited: bool
    retired: bool
    n: int


@dataclass(frozen=True)
class Planned:
    """Что будет с заметкой: what (правила — у plan), запись, номер ревизии, от которой начата правка, и тело, если
    оно собрано из текущей записи (заметка с amemo_id)."""
    what: str
    id: uuid.UUID | None = None
    n: int | None = None
    body: dict | None = None


# Что повторный перенос делает с заметкой (одни правила у просмотра и у записи):
# new — новая запись; same — то же содержание, пропуск; changed — новая ревизия; elsewhere — новая ревизия записи
# другого кристалла (заметка с amemo_id); edited — запись правили в amemo после переноса (или она сделана в amemo и
# выгружена), а заметка другая: остаётся как есть без overwrite; other — по тому же пути есть запись другого
# хранилища Obsidian этого кристалла: без overwrite заметка пишется новой записью, с overwrite заменяет ту;
# retired — запись слита или устарела: пропуск; cloud — запись подключённого облачного кристалла: пропуск с причиной.
CLOUD = "the record belongs to a connected cloud crystal: change it there"


def _existing(conn, crystal: uuid.UUID | None, kind: str) -> dict[str, list[_Match]]:
    """Записи кристалла из программы kind: путь заметки → записи с этим путём (у разных хранилищ путь совпадает)."""
    if crystal is None:
        return {}
    rows = conn.execute(
        "SELECT r.payload->'provenance'->>'import_path', a.id, r.payload->'provenance'->>'import_hash', "
        "r.payload->'provenance'->>'import_vault', cs.reason IS DISTINCT FROM %s, "
        "a.status IN ('deprecated', 'superseded'), r.n "
        "FROM atom a JOIN atom_current r ON r.atom_id = a.id JOIN changeset cs ON cs.id = r.changeset_id "
        "WHERE a.crystal = %s AND r.payload->'provenance'->>'import_source' = %s ORDER BY a.id",
        (REASON, crystal, kind)).fetchall()
    out: dict[str, list[_Match]] = {}
    for path, atom_id, digest, vault, edited, retired, n in rows:
        if path:
            out.setdefault(path, []).append(_Match(atom_id, digest, vault, edited, retired, n))
    return out


def same_vaults(source: Source, existing: dict[str, list[_Match]]) -> set[str | None]:
    """Какие хранилища кристалла — это хранилище: решают заметки, а не имя папки (оно совпадает у разных хранилищ и
    меняется у одного). Хранилище то же, если совпадает хотя бы половина путей меньшего из двух наборов. У Notion и
    Evernote путь сам называет страницу или блокнот: там всё, что есть, — этот источник."""
    groups: dict[str | None, set[str]] = {}
    for path, found in existing.items():
        for m in found:
            groups.setdefault(m.vault, set()).add(path)
    if source.kind != "obsidian":
        return set(groups)
    mine = {note.path for note in source.notes}
    return {vault for vault, paths in groups.items()
            if mine and paths and 2 * len(mine & paths) >= min(len(mine), len(paths))}


def vault_name(source: Source, existing: dict[str, list[_Match]]) -> str:
    """import_vault новых записей: имя источника, но если так уже называется другое хранилище этого кристалла
    (решили заметки, same_vaults), — с номером, чтобы два хранилища с одним именем не слились в одно."""
    names = {m.vault for found in existing.values() for m in found}
    if source.kind != "obsidian" or source.name not in names or source.name in same_vaults(source, existing):
        return source.name
    n = 2
    while f"{source.name} ({n})" in names:
        n += 1
    return f"{source.name} ({n})"


def _cloud(conn, crystal: uuid.UUID | None) -> bool:
    if crystal is None or conn.execute("SELECT to_regclass('remote')").fetchone()[0] is None:
        return False
    return conn.execute("SELECT 1 FROM remote WHERE crystal = %s AND coalesce(sync_state, '') <> 'detached'",
                        (crystal,)).fetchone() is not None


def _text(value, lang: str) -> str:
    if not isinstance(value, dict):
        return ""
    return str(value.get(lang) or next(iter(value.values()), "") or "")


def _by_id(conn, note: Note, kind: str, vault: str, crystal) -> Planned | None:
    """Заметка с amemo_id (выгружена из amemo): сравнивается с текущей записью, как в notes_md.import_. То же
    название, текст и теги — same; текущая ревизия не от переноса — edited; иначе правка начинается с текущего тела,
    чтобы источники, значения, коды и «о чём» остались. Записи нет — None (заметка ищется по пути)."""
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
        return Planned("retired", record_id)
    if _cloud(conn, home):
        return Planned("cloud", record_id)
    current = dict(row["payload"])
    lang = _lang(note)
    shown = _text(current.get("body"), lang) or _text(current.get("description"), lang)
    tags = sorted(t.lower() for t in current.get("tags") or [])
    provenance = current.get("provenance") or {}
    if (_text(current.get("label"), lang) == note.title and shown == note.body
            and tags == sorted(t.lower() for t in note.tags)) or provenance.get("import_hash") == note.hash:
        return Planned("same", record_id, row["n"])
    reason = conn.execute("SELECT reason FROM changeset WHERE id = %s", (row["changeset_id"],)).fetchone()[0]
    body = dict(current)
    body["label"] = {**(current.get("label") or {}), lang: note.title}
    if note.body:
        body["body"] = {**(current.get("body") or {}), lang: note.body}
    if note.tags:
        body["tags"] = list(note.tags)
    else:
        body.pop("tags", None)
    body["provenance"] = {**provenance, "import_source": kind, "import_vault": vault, "import_path": note.path,
                          "import_hash": note.hash}
    what = "edited" if reason != REASON else "changed" if home == crystal else "elsewhere"
    return Planned(what, record_id, row["n"], body)


def plan(conn, source: Source, crystal: uuid.UUID | None, existing=None) -> dict[str, Planned]:
    """Путь заметки → что с ней будет при переносе source в кристалл crystal (правила — над CLOUD). Без crystal
    (новый кристалл) всё новое, кроме заметок с amemo_id."""
    if existing is None:
        existing = _existing(conn, crystal, source.kind)
    same = same_vaults(source, existing)
    vault = vault_name(source, existing)
    out: dict[str, Planned] = {}
    for note in source.notes:
        found = _by_id(conn, note, source.kind, vault, crystal)
        if found is not None:
            out[note.path] = found
            continue
        candidates = existing.get(note.path, [])
        ours = sorted((m for m in candidates if m.vault in same), key=lambda m: m.vault != source.name)
        if not ours:
            other = next(iter(candidates), None)
            out[note.path] = Planned("other", other.id, other.n) if other else Planned("new")
            continue
        match = ours[0]
        if match.retired:
            out[note.path] = Planned("retired", match.id)
        elif match.hash == note.hash:
            out[note.path] = Planned("same", match.id, match.n)
        elif match.edited:
            out[note.path] = Planned("edited", match.id, match.n)
        else:
            out[note.path] = Planned("changed", match.id, match.n)
    return out


def holders(conn, source: Source) -> list[dict]:
    """Кристаллы, где уже есть заметки этого источника (по правилам same_vaults), — по числу совпавших путей:
    повторный перенос предлагает их."""
    paths = [note.path for note in source.notes]
    if not paths:
        return []
    rows = conn.execute(
        "SELECT DISTINCT a.crystal FROM atom a JOIN atom_current r ON r.atom_id = a.id "
        "JOIN crystal c ON c.id = a.crystal AND c.retired_at IS NULL "
        "WHERE r.payload->'provenance'->>'import_source' = %s AND r.payload->'provenance'->>'import_path' = ANY(%s)",
        (source.kind, paths)).fetchall()
    out = []
    for (crystal,) in rows:
        existing = _existing(conn, crystal, source.kind)
        same = same_vaults(source, existing)
        found = sum(1 for p in paths if any(m.vault in same for m in existing.get(p, [])))
        if found:
            name = conn.execute("SELECT name FROM crystal WHERE id = %s", (crystal,)).fetchone()[0]
            out.append({"id": str(crystal), "name": name, "notes": found})
    return sorted(out, key=lambda h: (-h["notes"], h["name"]))[:10]


def _gone_links(conn, ids: list[uuid.UUID]) -> set[frozenset]:
    """Пары записей, связь которых человек убрал (выведенная из оборота see_also) или запретил (link_veto):
    повторный перенос их не возвращает."""
    if not ids:
        return set()
    rows = conn.execute(
        "SELECT src_atom, dst_atom FROM link WHERE rel = %s AND retired_at IS NOT NULL "
        "AND src_atom = ANY(%s::uuid[]) AND dst_atom = ANY(%s::uuid[]) "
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


def preview(conn: psycopg.Connection, source: Source, *, agent: str, crystal=None) -> dict:
    """Отчёт просмотра; в базу ничего не пишет (только читает словари, шаблоны и записи). holders — кристаллы, где
    уже есть заметки этого источника; elsewhere и elsewhere_list — записи других кристаллов, которые перенос изменит
    (заметки с amemo_id), и при новом кристалле тоже. crystal — повторный перенос в действующий кристалл: заметки
    проверяются его видами, into — что будет с каждой заметкой (plan, те же правила, что write)."""
    crystal_id = crystals.as_id(crystal) if crystal is not None else None
    existing = _existing(conn, crystal_id, source.kind)
    planned = plan(conn, source, crystal_id, existing)
    rejected: list[dict] = []
    accepted: set[str] = set()
    warnings = list(source.warnings)
    found_folders: set[str] = set()
    tags: set[str] = set()
    for note in source.notes:
        p = planned[note.path]
        if p.what in ("same", "retired"):
            continue                           # не пишется: проверять нечего
        if p.what == "cloud":
            rejected.append({"path": note.path, "reason": CLOUD})
            continue
        body = p.body or payload(note, source.kind, vault=vault_name(source, existing))
        problems = _violations(conn, Proposal("atom", body, p.id if p.what != "other" else None), agent,
                               crystal_id)
        if problems:
            rejected.append({"path": note.path, "reason": "; ".join(problems)})
            continue
        accepted.add(note.path)
        tags.update(note.tags)
        folder, warning = place(note)
        if folder:
            found_folders.add(folder)
        if warning:
            warnings.append(warning)
    written = {path for path, p in planned.items() if p.what == "same"} | accepted
    elsewhere = [path for path, p in planned.items() if p.what == "elsewhere" and path in accepted]
    counts = {"notes": len(source.notes), "atoms": len(accepted), "folders": len(found_folders), "tags": len(tags),
              "links": len(pairs(source, written)), "dangling": len(source.dangling),
              "files": len(source.attachments), "files_size": sum(a.size for a in source.attachments),
              "unused": len(source.unused), "rejected": len(rejected), "elsewhere": len(elsewhere)}
    out = {"source": source.kind, "name": source.name, "counts": counts,
           "dangling": [{"path": p, "text": t} for p, t in source.dangling[:SAMPLE]],
           "unused": source.unused[:SAMPLE], "unsupported": _unsupported(source), "rejected": rejected,
           "warnings": warnings, "holders": holders(conn, source), "elsewhere_list": elsewhere}
    if crystal_id is not None:
        out["into"] = _against(conn, source, crystal_id, planned, accepted, existing)
    return out


def _against(conn, source: Source, crystal: uuid.UUID, planned, accepted: set[str], existing) -> dict:
    """Повторный перенос в кристалл crystal: числа и списки путей по plan (не прошедшие проверку не считаются: они
    уйдут в отчёт); links — связи, которых в кристалле ещё нет и которые человек не убирал; missing — записи этого
    хранилища, чьей заметки больше нет (они не трогаются; снятые не считаются); foreign — в кристалле есть заметки
    другого хранилища; other_list — пути, которые есть и там, и в источнике."""
    name = crystals.require_active(conn, crystal)
    lists: dict[str, list[str]] = {k: [] for k in ("new", "changed", "same", "edited", "other", "retired",
                                                   "elsewhere", "cloud")}
    for note in source.notes:
        what = planned[note.path].what
        if what in ("same", "retired", "cloud") or note.path in accepted:
            lists[what].append(note.path)
    paths = {note.path for note in source.notes}
    same = same_vaults(source, existing)
    missing = [{"path": path, "ref": f"atm:{m.id}"} for path, found in sorted(existing.items()) if path not in paths
               for m in found if not m.retired and m.vault in same]
    foreign = any(m.vault not in same for found in existing.values() for m in found)
    ids = {path: p.id for path, p in planned.items() if p.id is not None and p.what not in ("retired", "other")}
    present = {path for path, p in planned.items() if p.what == "same"} | accepted
    wanted = pairs(source, present)
    known = [(ids[a], ids[b]) for a, b in wanted if a in ids and b in ids]
    held = list(ids.values())
    have, gone = _have_links(conn, held), _gone_links(conn, held)
    links = len(wanted) - sum(1 for a, b in known if frozenset((a, b)) in have or frozenset((a, b)) in gone)
    return {"crystal": {"id": str(crystal), "name": name}, **{k: len(v) for k, v in lists.items()},
            "links": links, "missing": len(missing), "missing_list": missing,
            "changed_list": lists["changed"], "edited_list": lists["edited"],
            "other_list": lists["other"], "elsewhere_list": lists["elsewhere"], "cloud_list": lists["cloud"],
            "foreign": foreign}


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


def write(conn: psycopg.Connection, store, docs, source: Source, *, crystal, agent: str,
          progress: Callable[[dict], None] | None = None, cancel: threading.Event | None = None,
          overwrite: bool = False) -> dict:
    """Перенести source в действующий кристалл crystal (правила — у plan); ответ — итоговый отчёт. overwrite — взять
    текст из источника и для записей, правленных в amemo (edited), и для записей другого хранилища с теми же путями
    (other); без него первые остаются как есть (kept), вторые — рядом новыми записями. Каждая правка начинается с
    ревизии, которую видел план (base_revision): запись, изменённую в amemo, пока шёл перенос, он не перезаписывает,
    а оставляет и сообщает (kept), если не задан overwrite."""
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

    existing = _existing(conn, crystal, source.kind)
    planned = plan(conn, source, crystal, existing)
    vault = vault_name(source, existing)
    ids: dict[str, uuid.UUID] = {}
    counts = {"atoms": 0, "revised": 0, "same": 0, "kept": 0, "retired": 0, "elsewhere": 0}
    kept: list[str] = []
    elsewhere: list[str] = []
    rejected: list[dict] = []
    warnings = list(source.warnings)
    todo: list[tuple[Note, Proposal, str | None, str]] = []
    spell = drafts.Speller(conn)                # одно написание тега на весь запуск: из пула, иначе первое
    for note in source.notes:
        p = planned[note.path]
        if p.what == "retired":                # слита или устарела: заметка не пишется и связей не даёт
            counts["retired"] += 1
            tick("notes")
            continue
        if p.what == "cloud":
            rejected.append({"path": note.path, "reason": CLOUD})
            tick("notes")
            continue
        if p.what == "same" or (p.what == "edited" and not overwrite):
            ids[note.path] = p.id
            if p.what == "same":
                counts["same"] += 1
            else:
                counts["kept"] += 1
                kept.append(note.path)
            tick("notes")
            continue
        body = p.body or payload(note, source.kind, [stored[x] for x in note.attachments if x in stored],
                                 vault=vault)
        if body.get("tags"):
            # каждый тег — в написании, которое уже есть в пуле, как при записи из редактора
            body["tags"] = spell(body["tags"])
        folder, warning = place(note)
        if warning:
            warnings.append(warning)
        record_id = None if p.what == "new" or (p.what == "other" and not overwrite) else p.id
        base = p.n if record_id is not None and not overwrite else None
        todo.append((note, Proposal("atom", body, record_id, base_revision=base),
                     folder if record_id is None else None, p.what))
    for start in range(0, len(todo), BATCH):
        part = todo[start:start + BATCH]
        results = _submit(conn, store, docs, [p for _, p, _, _ in part], [], agent=agent, crystal=crystal)
        placed: dict[str, list[str]] = {}
        for (note, proposal, folder, what), result in zip(part, results):
            if isinstance(result, uuid.UUID):
                ids[note.path] = result
                if not proposal.record_id:
                    counts["atoms"] += 1
                elif what == "elsewhere":
                    counts["elsewhere"] += 1
                    elsewhere.append(note.path)
                else:
                    counts["revised"] += 1
                if folder:
                    placed.setdefault(folder, []).append(f"atm:{result}")
            elif result == STALE:              # запись изменили в amemo, пока шёл перенос: она остаётся
                ids[note.path] = proposal.record_id
                counts["kept"] += 1
                kept.append(note.path)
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

    paths = {note.path for note in source.notes}
    same = same_vaults(source, existing)
    written_tags = {t for note in source.notes if note.path in ids for t in note.tags}
    return {"crystal": {"id": str(crystal), "name": name},
            "counts": {**counts, "links": made_links, "files": len(stored), "tags": len(written_tags),
                       "dangling": len(source.dangling), "unused": len(source.unused), "rejected": len(rejected)},
            "rejected": rejected, "unused": source.unused,
            "missing": [{"path": path, "ref": f"atm:{m.id}"} for path, found in sorted(existing.items())
                        if path not in paths for m in found if not m.retired and m.vault in same],
            "kept": kept, "elsewhere": elsewhere,
            "unsupported": _unsupported(source), "warnings": warnings}
