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
кристалла с тем же import_source (с amemo_id в шапке — по нему, как в notes_md). Тот же import_hash — пропуск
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


def payload(note: Note, kind: str, attachments: list[dict] | None = None) -> dict:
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
    provenance = {**note.origin, "import_source": kind, "import_path": note.path, "import_hash": note.hash,
                  "import_created": note.created, "import_updated": note.updated}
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


def _violations(conn, proposal: Proposal, agent: str) -> list[str]:
    report = Report()
    level1.check(conn, [proposal], [], report, agent=agent)
    return [f"{i.code}: {i.message}" for i in report.violations()]


def _unsupported(source: Source) -> list[dict]:
    return [{"kind": kind, "count": count} for kind, count in sorted(source.unsupported.items())]


def preview(conn: psycopg.Connection, source: Source, *, agent: str, crystal=None) -> dict:
    """Отчёт просмотра; в базу ничего не пишет (только читает словари, шаблоны и записи по amemo_id). crystal —
    повторный перенос в действующий кристалл: into — что станет новым, изменённым, останется без изменений и чего
    в источнике больше нет (по тем же правилам, что write)."""
    rejected: list[dict] = []
    accepted: set[str] = set()
    warnings = list(source.warnings)
    found_folders: set[str] = set()
    tags: set[str] = set()
    for note in source.notes:
        found = _amemo_record(conn, note)
        problems = _violations(conn, Proposal("atom", payload(note, source.kind), found and found[0]), agent)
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
    counts = {"notes": len(source.notes), "atoms": len(accepted), "folders": len(found_folders), "tags": len(tags),
              "links": len(pairs(source, accepted)), "dangling": len(source.dangling),
              "files": len(source.attachments), "files_size": sum(a.size for a in source.attachments),
              "unused": len(source.unused), "rejected": len(rejected)}
    out = {"source": source.kind, "name": source.name, "counts": counts,
           "dangling": [{"path": p, "text": t} for p, t in source.dangling[:SAMPLE]],
           "unused": source.unused[:SAMPLE], "unsupported": _unsupported(source), "rejected": rejected,
           "warnings": warnings}
    if crystal is not None:
        out["into"] = _against(conn, source, crystals.as_id(crystal), accepted)
    return out


def _against(conn, source: Source, crystal: uuid.UUID, accepted: set[str]) -> dict:
    """Повторный перенос в кристалл crystal: заметка с тем же import_hash — same, с другим — changed, без пары —
    new (не прошедшие проверку не считаются: они уйдут в отчёт); missing — записи кристалла из этого источника,
    чьей заметки больше нет (они не трогаются)."""
    name = crystals.require_active(conn, crystal)
    existing = _existing(conn, crystal, source.kind)
    counts = {"new": 0, "changed": 0, "same": 0}
    for note in source.notes:
        found = _amemo_record(conn, note) or existing.get(note.path)
        if found and found[1] == note.hash:
            counts["same"] += 1
        elif note.path in accepted:
            counts["changed" if found else "new"] += 1
    paths = {note.path for note in source.notes}
    missing = [{"path": path, "ref": f"atm:{rid}"} for path, (rid, _) in sorted(existing.items()) if path not in paths]
    return {"crystal": {"id": str(crystal), "name": name}, **counts, "missing": len(missing),
            "missing_list": missing[:SAMPLE]}


def _existing(conn, crystal: uuid.UUID, kind: str) -> dict[str, tuple[uuid.UUID, str | None]]:
    """Атомы кристалла из этого источника: путь заметки → (id, import_hash текущей ревизии)."""
    rows = conn.execute(
        "SELECT r.payload->'provenance'->>'import_path', a.id, r.payload->'provenance'->>'import_hash' "
        "FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s "
        "AND r.payload->'provenance'->>'import_source' = %s ORDER BY a.id", (crystal, kind)).fetchall()
    return {path: (atom_id, digest) for path, atom_id, digest in rows if path}


def _reason(made: check.Submitted) -> str:
    return "; ".join(f"{i.get('where', '')}: {i.get('message', i.get('code', ''))}"
                     for i in (made.report.get("issues") or []) if i.get("severity") == "violation")


def _submit(conn, store, docs, proposals: list[Proposal], links: list[dict], *, agent: str,
            crystal: uuid.UUID) -> list[uuid.UUID | str]:
    """Пачка через проверку: по предложению — id записи или причина отказа. Отклонённая пачка из нескольких —
    по одному предложению (связи — по одной связи)."""
    made = check.submit(conn, store, docs, proposals, links, agent=agent, reason=REASON, crystal=crystal)
    if made.state == "approved":
        return [rec["record_id"] for rec in made.records] if proposals else ["" for _ in links]
    if len(proposals) + len(links) == 1:
        return [_reason(made) or "rejected by the check"]
    if proposals:
        return [_submit(conn, store, docs, [p], [], agent=agent, crystal=crystal)[0] for p in proposals]
    return [_submit(conn, store, docs, [], [lk], agent=agent, crystal=crystal)[0] for lk in links]


def write(conn: psycopg.Connection, store, docs, source: Source, *, crystal, agent: str,
          progress: Callable[[dict], None] | None = None, cancel: threading.Event | None = None) -> dict:
    """Перенести source в действующий кристалл crystal (правила — в описании модуля); ответ — итоговый отчёт."""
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
    ids: dict[str, uuid.UUID] = {}
    counts = {"atoms": 0, "revised": 0, "same": 0}
    rejected: list[dict] = []
    warnings = list(source.warnings)
    todo: list[tuple[Note, Proposal, str | None]] = []
    spell = drafts.Speller(conn)                # одно написание тега на весь запуск: из пула, иначе первое
    for note in source.notes:
        body = payload(note, source.kind, [stored[p] for p in note.attachments if p in stored])
        found = _amemo_record(conn, note) or existing.get(note.path)
        record_id = found[0] if found else None
        if found and found[1] == note.hash:
            ids[note.path] = record_id
            counts["same"] += 1
            tick("notes")
            continue
        if body.get("tags"):
            # каждый тег — в написании, которое уже есть в пуле, как при записи из редактора
            body["tags"] = spell(body["tags"])
        folder, warning = place(note)
        if warning:
            warnings.append(warning)
        todo.append((note, Proposal("atom", body, record_id), folder if record_id is None else None))
    for start in range(0, len(todo), BATCH):
        part = todo[start:start + BATCH]
        results = _submit(conn, store, docs, [p for _, p, _ in part], [], agent=agent, crystal=crystal)
        placed: dict[str, list[str]] = {}
        for (note, proposal, folder), result in zip(part, results):
            if isinstance(result, uuid.UUID):
                ids[note.path] = result
                counts["revised" if proposal.record_id else "atoms"] += 1
                if folder:
                    placed.setdefault(folder, []).append(f"atm:{result}")
            else:
                rejected.append({"path": note.path, "reason": result})
        for folder, refs in placed.items():
            folders.move_many(conn, refs, folder, agent=agent)
        tick("notes", len(part))

    wanted = [(ids[a], ids[b]) for a, b in pairs(source, set(ids))]
    have = {frozenset(row) for row in conn.execute(
        "SELECT src_atom, dst_atom FROM link WHERE rel = %s AND retired_at IS NULL "
        "AND src_atom = ANY(%s::uuid[]) AND dst_atom = ANY(%s::uuid[])",
        (REL, list(ids.values()), list(ids.values()))).fetchall()}
    links = [{"rel": REL, "src": f"atm:{a}", "dst": f"atm:{b}"} for a, b in wanted if frozenset((a, b)) not in have]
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
    written_tags = {t for note in source.notes if note.path in ids for t in note.tags}
    return {"crystal": {"id": str(crystal), "name": name},
            "counts": {**counts, "links": made_links, "files": len(stored), "tags": len(written_tags),
                       "dangling": len(source.dangling), "unused": len(source.unused), "rejected": len(rejected)},
            "rejected": rejected, "unused": source.unused,
            "missing": [{"path": path, "ref": f"atm:{rid}"} for path, (rid, _) in sorted(existing.items())
                        if path not in paths],
            "unsupported": _unsupported(source), "warnings": warnings}
