"""Подборки amem.bundle/3: отбор записей, экспорт в папку или zip, проверка без базы (спецификация 3c, разд. 4;
objects-as-atoms, разд. 4.2).

Подборка — папка (или zip той же структуры): manifest.json и части JSON Lines — atoms, links, objects, sources,
concepts; объект (бывшая сущность) — атом вида семьи object, ссылки только atm:. Импорт читает и amem.bundle/1:
строка entities.jsonl становится атомом с тем же id (kind из entity_class), хэш сверяется с телом как есть, а
записывается тело в форме атома (legacy_entities.as_atom_payload); по выбору — файлы объектов objects/sha256/<hex> и копии пакетов packs/<name>/. Записи идут
как есть: id, key, статус и текущая ревизия с каноническим телом и content_hash — получатель узнаёт то же
содержание по хэшу. Манифест пишется последним и даёт sha256 каждого файла: inspect сверяет их без базы.
Импорт (import_) вливает подборку с теми же id и ничего не затирает: расхождение с локальной записью — ревизия,
ждущая решения человека (пункт imported); устройство — в докстринге import_.

Отбор: запись попадает, если подходит под все заданные условия (пустое условие не ограничивает): crystals —
кристаллы, tags (tags_mode: any — любой из тегов, all — все сразу), kinds (entity_classes — устаревшее имя, сливается
с kinds), refs — явные ссылки (atm: / ent:), projects (project — один) — записи проектов, то, что входит в них по
part_of, и атомы о них или в их scope (lookup.project_sql, как в списке записей), authors — чьи записи
(authorship.check_scope, как в списке). Selection() без условий — вся база. Статус (по умолчанию — все, кроме
rejected), since и приватность ограничивают всегда; visibility: private исключается, пока не задано
include_private. Пустой отбор — отказ bundle_empty; count считает записи отбора, не записывая файла.
Замыкание — всегда, до неподвижной точки: все поля-ссылки тел (canon.ref_fields: about,
scope.project, sources[].edition, edition_of, derived_from, content.formula.symbols[].term) у записей подборки и
у записей, пришедших замыканием; связи с обоими концами в подборке (и выведенные из оборота); объекты источников и приложенные файлы;
пакеты кодов и понятия агентов. Записи замыкания идут с любым статусом и вне since — ради целостности ссылок:
иначе получатель не примет подборку (ref_unknown). Исключение — атом rejected или приватный (без include_private):
выгрузить его молча нельзя, и подборка отклоняется (bundle_blocked) с их перечнем и с записями отбора, которые на
них ссылаются; с leave_out эти записи остаются дома, и ответ называет их (left).

Personal-memory data (optional parts, absent from older bundles, which import as before): each record names its
original author (author); splits.jsonl holds every split whose parent and children all travel, bound to the parent
revision by content_hash, with stage, confirming owner and undo report — a split of a parent left out (private) is
left out with its quotes; molecules.jsonl holds molecules whose current members all travel, with their history. A
bundle never carries review evidence: a link not written by a person is imported as an unreviewed machine link
(IMPORTED_MACHINE_LINK, class unknown), whatever review accepted it at the source, and a local owner veto always wins.
The whole-vault copy with that evidence is a backup (amemo/backup.py).

People (amem.bundle/3, spec 2026-12-13-amemo-person-identity-design): beside each agent goes its person {uid, name}
or null — author_person beside author, person in revision and in every history line. Import registers them in person
(uid and name, without an agent; a known uid is left alone), writes import_history.person and author_persons in the
import report. The import changeset stays the importer's. A bundle of an older format reads as before: no people.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import ntpath
import os
import re
import shutil
import sys
import tempfile
import unicodedata
import uuid
import zipfile
import zlib
from collections.abc import Callable
from dataclasses import dataclass, field, fields
from datetime import date, datetime, timezone
from pathlib import Path, PurePosixPath

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from .catalyst import credits
from . import (__version__, authorship, canon, crystals, identity, keys, lang, legacy_entities, lookup, mine, model_v1,
               objects, packs, records, review, verbatim, visibility, vocab)
from .ids import uuid7
from .ocfl_store import StoreError
from .records import PREFIX, RecordError, Target

FORMAT = "amem.bundle/3"
# a bundle with a document card (literature 10.5): an a18 reader stops on it with its one clear line; signatures and
# keys.jsonl alone keep FORMAT, and so does any bundle without a new field of the literature work
FORMAT_CARDS = "amem.bundle/4"
# импорт /1 — бессрочно (спецификация objects-as-atoms, разд. 4.6); /2 — до людей (person identity): человек — null
READABLE = ("amem.bundle/1", "amem.bundle/2", "amem.bundle/3", "amem.bundle/4")
STATUSES = ("draft", "needs_review", "auto_verified", "verified", "rejected", "deprecated", "superseded")
DEFAULT_STATUSES = tuple(s for s in STATUSES if s != "rejected")
OUTDATED = ("deprecated", "superseded")
PARTS = ("atoms.jsonl", "links.jsonl", "objects.jsonl", "sources.jsonl", "concepts.jsonl")
PARTS_V1 = ("entities.jsonl", *PARTS)
# Optional parts (migration 0017, amemo/derived.py): owner-confirmed splits and molecules whose atoms all travel in the
# bundle. A bundle without them (older ones) imports as before; an older reader lists them as unexpected files.
DERIVED_PARTS = ("splits.jsonl", "molecules.jsonl")
# net-11: keys and statements of the people who signed the shown revisions, one line per person; optional, an older
# reader takes it as one more part and does not read it
KEYS_PART = "keys.jsonl"
# Agent of the changeset that writes a machine link from a bundle: no model acted in this base, and the review that
# accepted the link elsewhere did not happen here, so the link stays an unreviewed machine link (link_review
# review_classes: unknown) until this base's own review accepts it. The source agent stays in the changeset report.
IMPORTED_MACHINE_LINK = "model:amemo-bundle-import"
# пределы распаковки zip: подборка из чужих рук не должна заполнить диск или зависнуть на миллионе записей
MAX_UNPACKED = 4 << 30              # байт в сумме
MAX_MEMBERS = 200_000               # файлов в архиве
MAX_RATIO = 200                     # сжатие больше 200:1 у файла больше RATIO_FROM — признак zip-бомбы
RATIO_FROM = 1 << 20


class BundleError(ValueError):
    """Неверный отбор, подборка, которую нельзя записать или принять, или повреждённая подборка.

    code — код отказа импорта из CheckCode (bundle_pack_missing, bundle_key_collision), отказа экспорта (bundle_empty,
    bundle_blocked) или None; details — для машины: missing, collisions, report (отчёт amem.check/1 уровня 1), blocked
    и records (_blocked)."""

    def __init__(self, message: str, *, code: str | None = None, **details):
        # сообщение уходит наружу (ответ службы, вывод CLI): полных путей на диске в нём нет — только имя файла,
        # даже если путь пришёл в тексте вложенной ошибки (OSError, StoreError)
        super().__init__(_without_paths(message))
        self.code, self.details = code, details


_ABSOLUTE = re.compile(r"(?<![\w.~])/(?:[^\s/:'\"()]+/)+([^\s/:'\"()]+)")


def _without_paths(text: str) -> str:
    """Абсолютные пути в тексте → последнее имя: «/…/uploads/<id>/bundle.zip» → «bundle.zip»."""
    return _ABSOLUTE.sub(r"\1", text)


def _reason(e: BaseException) -> str:
    """Причина ошибки без пути: у OSError — strerror, иначе текст ошибки."""
    if isinstance(e, OSError) and e.strerror:
        return e.strerror
    return str(e)


@dataclass(frozen=True)
class Selection:
    """Условия отбора (разд. 4.1). Ссылки — atm:/ent: с UUID или ключом; projects — тоже, подходит любой; project —
    один проект, прежнее поле. entity_classes — устаревшее имя kinds (до 0.3.0): коды сливаются. crystals — UUID
    кристаллов. authors — слова и id авторов, как у списка записей."""
    tags: tuple[str, ...] = ()
    project: str | None = None
    kinds: tuple[str, ...] = ()
    entity_classes: tuple[str, ...] = ()
    refs: tuple[str, ...] = ()
    statuses: tuple[str, ...] = DEFAULT_STATUSES
    since: datetime | None = None
    include_private: bool = False
    crystals: tuple[str, ...] = ()
    projects: tuple[str, ...] = ()
    authors: tuple[str, ...] = ()
    tags_mode: str = "any"

    def __post_init__(self):
        # строка вместо кортежа дала бы отбор по буквам: tags="shared" — теги «s», «h», …
        for name in ("tags", "kinds", "entity_classes", "refs", "statuses", "crystals", "projects", "authors"):
            value = getattr(self, name)
            if isinstance(value, (str, bytes)) or not isinstance(value, (tuple, list)) or \
                    not all(isinstance(v, str) for v in value):
                raise BundleError(f"Selection.{name}: a tuple of strings is required, got {value!r}")
        if self.project is not None and not isinstance(self.project, str):
            raise BundleError(f"Selection.project: a string atm:… is required, got {self.project!r}")
        if self.tags_mode not in ("any", "all"):
            raise BundleError(f"Selection.tags_mode: any or all is required, got {self.tags_mode!r}")
        try:
            authorship.check_scope(self.authors, "Selection.authors")
        except ValueError as e:
            raise BundleError(str(e)) from None

    def as_json(self) -> dict:
        out = {}
        for f in fields(self):
            v = getattr(self, f.name)
            out[f.name] = list(v) if isinstance(v, (tuple, list)) else v.isoformat() if isinstance(v, datetime) else v
        return out


def _json(value):
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    raise TypeError(f"{type(value).__name__} does not convert to JSON")


def _ref_uuid(ref: str) -> uuid.UUID:
    """Каноническая ссылка тела (atm:/ent:/obj:<UUID>) → UUID."""
    return uuid.UUID(ref.split(":", 1)[1])


def _resolve(conn, ref: str, allowed: tuple[str, ...]) -> tuple[Target, uuid.UUID]:
    """Ссылка отбора → вид записи (atom) и id; по UUID или ключу; ent: — псевдоним atm:; записи нет — BundleError."""
    prefix, _, rest = ref.partition(":") if isinstance(ref, str) else ("", "", "")
    if prefix not in allowed or not rest:
        raise BundleError(f"{ref!r}: a reference {' or '.join(p + ':' for p in allowed)}<UUID or key> is required")
    try:
        return records.resolve(conn, ref)
    except RecordError as e:
        raise BundleError(f"{ref}: no such record") from e


def _containers(conn, start: set[uuid.UUID], statuses: list[str]) -> set[uuid.UUID]:
    """Записи, в которые start входит по действующим part_of (вверх), со статусом из отбора; UNION рвёт циклы."""
    if not start:
        return set()
    rows = conn.execute(
        "WITH RECURSIVE up(id) AS (SELECT unnest(%s::uuid[]) UNION SELECT l.dst_atom FROM link l JOIN up u "
        "ON l.src_atom = u.id WHERE l.rel = 'part_of' AND l.retired_at IS NULL) "
        "SELECT up.id FROM up JOIN atom e ON e.id = up.id WHERE e.status = ANY(%s)",
        (list(start), statuses)).fetchall()
    return {r[0] for r in rows}


_PRIVATE = "coalesce(r.payload->'scope'->>'visibility', '') = 'private'"


def _conditions(conn, s: Selection, owner: str | None) -> tuple[str, list[str], dict]:
    """FROM, условия и параметры отбора, кроме статуса и приватности: одни у экспорта и у его счёта. rec — запись, r —
    её текущая ревизия, та же, что в atom_current: соединение с самим видом сортировало бы все ревизии базы с телами.
    owner — чьи записи «mine» в authors."""
    unknown = set(s.statuses) - set(STATUSES)
    if unknown:
        raise BundleError(f"statuses: unknown statuses {sorted(unknown)}")
    if s.since is not None and (not isinstance(s.since, datetime) or s.since.tzinfo is None):
        raise BundleError(f"since {s.since!r}: a time with a time zone is required")
    try:
        homes = [uuid.UUID(crystal) for crystal in s.crystals]
    except ValueError:
        raise BundleError(f"crystals {list(s.crystals)}: the UUIDs of crystals are required") from None
    refs = [_resolve(conn, ref, ("atm", "ent"))[1] for ref in s.refs]
    projects = [_resolve(conn, ref, ("atm", "ent"))[1] for ref in _projects(s)]
    kinds = list(dict.fromkeys([*s.kinds, *s.entity_classes]))
    tags = sorted({unicodedata.normalize("NFC", tag) for tag in s.tags})        # в теле ревизии теги — в NFC (canon)
    # наборы тегов, любого из которых довольно: оператор @> идёт по индексу тегов, ?| — нет
    sets = [tags] if s.tags_mode == "all" else [[tag] for tag in tags]
    params = {"since": s.since, "tags": [json.dumps(one, ensure_ascii=False) for one in sets], "kinds": kinds,
              "atoms": refs, "homes": homes,
              **(lookup.project_params(conn, projects) if projects else {})}
    where = [visibility.sql("rec"),
             *(["r.payload->'tags' @> ANY(%(tags)s::jsonb[])"] if tags else []),
             *(["rec.kind = ANY(%(kinds)s::text[])"] if kinds else []),
             *(["rec.id = ANY(%(atoms)s::uuid[])"] if refs else []),
             *(["rec.crystal = ANY(%(homes)s::uuid[])"] if homes else []),
             *(["r.recorded_at >= %(since)s"] if s.since is not None else []),
             *([lookup.project_sql("r")] if projects else [])]
    authorship.scope_condition(conn, "atom", "rec.id", list(s.authors), owner, where, params)
    return ("atom rec JOIN atom_revision r ON r.atom_id = rec.id AND r.review_state <> 'declined' "
            f"AND {lookup._shown('atom')}"), where, params


def _projects(s: Selection) -> list[str]:
    return list(dict.fromkeys([*([s.project] if s.project else []), *s.projects]))


def _select(conn, s: Selection, owner: str | None = None, columns: str = "rec.id") -> list[tuple]:
    """Записи по условиям отбора, до замыкания: столбцы columns записи rec и её текущей ревизии r."""
    source, where, params = _conditions(conn, s, owner)
    where = ["rec.status = ANY(%(statuses)s::text[])", *([] if s.include_private else [f"NOT ({_PRIVATE})"]), *where]
    return conn.execute(f"SELECT {columns} FROM {source} WHERE {' AND '.join(where)}",
                        {**params, "statuses": list(s.statuses)}).fetchall()


def count(conn: psycopg.Connection, selection: Selection, *, owner: str | None = None, private: bool = True,
          outdated: tuple[str, ...] = OUTDATED) -> dict[str, int]:
    """Сколько записей взял бы export по этому отбору, без файла: records — войдут; outdated — подходят во всём, кроме
    статуса (outdated, которых нет в statuses); private — подходят, но личные. Вместе — то, что взял бы отбор со всеми
    ними. Версии одной записи в разных кристаллах — одна запись, как в подборке (_one_version). Записи, которые
    придут по ссылкам тел, не считаются: для них нужно читать тела.

    private=False — спрашивает не владелец базы: личных записей нет ни в одном числе, даже с include_private."""
    source, where, params = _conditions(conn, selection, owner)
    if not private:
        where.append(f"NOT ({_PRIVATE})")
    hidden = "false" if selection.include_private else _PRIVATE
    row = conn.execute(
        "SELECT count(*) FILTER (WHERE taken), count(*) FILTER (WHERE NOT taken AND open), "
        "count(*) FILTER (WHERE NOT taken AND NOT open) FROM ("
        f"SELECT bool_or(rec.status = ANY(%(statuses)s::text[]) AND NOT ({hidden})) AS taken, "
        f"bool_or(NOT ({hidden})) AS open FROM {source} "
        f"WHERE {' AND '.join(['rec.status = ANY(%(looked)s::text[])', *where])} "
        "GROUP BY coalesce(rec.origin, rec.id)) x",
        {**params, "statuses": list(selection.statuses), "looked": [*selection.statuses, *outdated]}).fetchone()
    return dict(zip(("records", "outdated", "private"), row))


def _current(conn, target: Target, ids: set[uuid.UUID]) -> dict[uuid.UUID, dict]:
    """Текущие ревизии записей одним запросом: id → строка записи и ревизии. target — только atom (entity — то же,
    устаревшее имя). Записи, которой вызов не видит (visibility), для него нет."""
    if not ids:
        return {}
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            "SELECT rec.id AS record_id, rec.key, rec.status, rec.folder, rec.kind AS code, r.id, r.n, "
            "r.schema_version, "
            "r.content_hash, r.payload, r.review_state, r.recorded_at, r.changeset_id, cs.agent FROM atom_current r "
            "JOIN atom rec ON rec.id = r.atom_id JOIN changeset cs ON cs.id = r.changeset_id "
            f"WHERE rec.id = ANY(%s) AND {visibility.sql('rec')}", (list(ids),)).fetchall()
    return {r["record_id"]: r for r in rows}


def _body_refs(payload: dict) -> set[uuid.UUID]:
    """Ссылки тела на записи (atm: и прежние ent:) — по полям canon.ref_fields (файлы собираются отдельно)."""
    out: set[uuid.UUID] = set()
    for path, prefixes in canon.ref_fields("atom").items():
        if "atm" in prefixes:
            out |= {_ref_uuid(ref) for _, ref in canon.values_at(payload, path)
                    if isinstance(ref, str) and ref.split(":", 1)[0] in ("atm", "ent")}
    return out


def _private(row: dict) -> bool:
    return (row["payload"].get("scope") or {}).get("visibility") == "private"


def _closure(conn, s: Selection, chosen: dict[uuid.UUID, dict], *,
             leave_out: bool = False) -> tuple[dict[uuid.UUID, dict], list[dict]]:
    """Отбор и всё, на что ссылаются тела его записей и записей, пришедших так же, — до неподвижной точки.

    Ответ — текущие ревизии записей и пустой список. Запись-цель rejected, приватная (без include_private) или без
    действующей ревизии — BundleError с перечнем: подборка без неё сломала бы ссылку у получателя. С leave_out вместо
    отказа остаются дома записи отбора, которые ведут к таким сами или через другие: второе в ответе — они
    (_blocked)."""
    atoms = dict(chosen)
    want: set[uuid.UUID] = set()
    fresh = list(atoms.items())
    visited = set(atoms)
    refs: dict[uuid.UUID, set[uuid.UUID]] = {}
    refused: dict[uuid.UUID, str] = {}
    while True:
        for atom_id, row in fresh:
            refs[atom_id] = _body_refs(row["payload"])
            want |= refs[atom_id]
        fresh = []
        new = want - visited
        if not new:
            break
        visited |= new
        got = _current(conn, "atom", new)
        for atom_id in sorted(new):
            row = got.get(atom_id)
            why = ("missing" if row is None else "rejected" if row["status"] == "rejected"
                   else "private" if not s.include_private and _private(row) else None)
            if why:
                refused[atom_id] = why
            else:
                atoms[atom_id] = row
                fresh.append((atom_id, row))
    if not refused:
        return atoms, []
    held = _held(refs, refused)
    left = _blocked(chosen, held)
    if not leave_out and visibility.current() is not None:
        # an agent does not see some of them: none is named (amemo.rights)
        raise BundleError("records of the bundle refer to records that cannot be exported — leave out the records "
                          "that refer to them (leave_out)", code="bundle_blocked", blocked=[], records=left)
    if not leave_out:
        targets = ", ".join(f"atm:{atom_id} ({'no current revision' if why == 'missing' else why})"
                            for atom_id, why in refused.items())
        raise BundleError(f"records of the bundle refer to atoms that cannot be exported: {targets} — leave out the "
                          "records that refer to them (leave_out) or set include_private", code="bundle_blocked",
                          blocked=[{"ref": f"atm:{atom_id}", "why": why} for atom_id, why in refused.items()],
                          records=left)
    # what only the records left at home brought in stays at home with them
    kept: set[uuid.UUID] = set()
    reached = set(chosen) - held.keys()
    while reached:
        kept |= reached
        reached = {ref for atom_id in reached for ref in refs[atom_id]} - kept
    return {atom_id: row for atom_id, row in atoms.items() if atom_id in kept}, left


def _held(refs: dict[uuid.UUID, set[uuid.UUID]], refused: dict[uuid.UUID, str]) -> dict[uuid.UUID, str]:
    """Записи, которые ведут к refused по ссылкам refs (сами или через другие), и почему: к чему ведут — private,
    rejected или missing; ведёт к разным — первое из них."""
    back: dict[uuid.UUID, set[uuid.UUID]] = {}
    for atom_id, targets in refs.items():
        for target in targets:
            back.setdefault(target, set()).add(atom_id)
    held: dict[uuid.UUID, str] = {}
    for why in ("private", "rejected", "missing"):
        reached = {atom_id for atom_id, reason in refused.items() if reason == why}
        while reached:
            reached = {source for target in reached for source in back.get(target, ())} - held.keys()
            held.update(dict.fromkeys(reached, why))
    return held


def _blocked(chosen: dict[uuid.UUID, dict], held: dict[uuid.UUID, str]) -> list[dict]:
    """Записи отбора из held для ответа: ссылка, название и причина. Названия того, к чему они ведут, не говорятся:
    личная запись остаётся личной."""
    out = []
    for atom_id in sorted(chosen.keys() & held.keys()):
        ref = f"atm:{atom_id}"
        label = lang.pick(chosen[atom_id]["payload"].get("label"), lang.current())
        out.append({"ref": ref, "label": label or ref, "why": held[atom_id]})
    return out


def _revision(row: dict, persons: dict[str, dict | None]) -> dict:
    return {"id": str(row["id"]), "n": row["n"], "schema_version": row["schema_version"],
            "content_hash": row["content_hash"], "payload": row["payload"], "agent": row["agent"],
            "person": persons.get(str(row["changeset_id"])),
            "recorded_at": row["recorded_at"].isoformat(), "review_state": row["review_state"]}


def _record_rows(conn, target: Target, current: dict[uuid.UUID, dict], with_history: bool) -> list[dict]:
    """Строки atoms.jsonl: запись и её текущая ревизия как есть; история — остальные ревизии.
    author — original author of the record (amemo.authorship; None — unknown), not the author of the shown revision:
    the importing base keeps it in provenance.origin_agent. author_person and person of each revision — their person
    {uid, name} or None (amemo.identity)."""
    out = []
    refs = [f"atm:{record_id}" for record_id in current]
    origins, people = authorship.origins(conn, refs), authorship.origin_persons(conn, refs)
    histories = {record_id: [h for h in lookup.history(conn, target, record_id) if h["id"] != row["id"]]
                 for record_id, row in current.items()} if with_history else {}
    persons = identity.of_changesets(conn, [r["changeset_id"] for r in [*current.values(),
                                                                        *(h for hs in histories.values() for h in hs)]])
    for record_id in sorted(current):
        row = current[record_id]
        item = {"id": str(record_id), "key": row["key"], "kind": row["code"], "status": row["status"],
                "author": origins.get(f"atm:{record_id}"), "author_person": people.get(f"atm:{record_id}"),
                "revision": _revision(row, persons)}
        if row.get("folder"):
            item["folder"] = row["folder"]          # папка — метаданные, не часть ревизии: импорт ставит её новым
        if with_history:
            item["history"] = [_revision(h, persons) for h in histories[record_id]]
        out.append(item)
    # the author's exact strings beside each canonical body (amemo.verbatim): optional, older readers ignore them
    revisions = [r for item in out for r in [item["revision"], *item.get("history", [])]]
    exact = verbatim.load(conn, target, [uuid.UUID(r["id"]) for r in revisions])
    signatures = credits.revisions(conn, [r["id"] for r in revisions])
    for r in revisions:
        r["credit"] = signatures[r["id"]]
        if exact.get(uuid.UUID(r["id"])):
            r["verbatim"] = exact[uuid.UUID(r["id"])]
    # net-11: the shown revision carries its signatures as in the exchange document; rows of history have none
    from . import text_signatures
    signed = text_signatures.of_revisions(conn, [uuid.UUID(item["revision"]["id"]) for item in out])
    for item in out:
        got = signed.get(uuid.UUID(item["revision"]["id"]))
        if got:
            item["revision"]["signatures"] = got
    # lit-30b: the witnesses of checks of the shown revision, and this base's own check where it found the quote
    from . import witness
    witnessed = witness.bundled(conn, [uuid.UUID(item["revision"]["id"]) for item in out])
    for item in out:
        got = witnessed.get(uuid.UUID(item["revision"]["id"]))
        if got:
            item["revision"]["witnesses"] = got
    return out


def _key_rows(conn, atom_rows: list[dict]) -> list[dict]:
    """keys.jsonl (net-11, part 8): one line per person who signed a shown revision, in the form of the field keys of
    the person document: the person statements of the signing ids, computer and cancel of the signing keys."""
    from . import person_keys

    signers: dict[str, set[tuple[str, str]]] = {}
    for row in atom_rows:
        for item in row["revision"].get("signatures") or []:
            claim = keys.parse_signed(item.get("signed")) or {}
            if all(isinstance(claim.get(k), str) for k in ("uid", "id", "key")):
                signers.setdefault(claim["uid"], set()).add((claim["id"], claim["key"]))
    return person_keys.bundle_keys(conn, signers)


def _links(conn, nodes: set[uuid.UUID]) -> list[dict]:
    """Связи с обоими концами в подборке, включая выведенные из оборота."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            # a link of a cloud copy leaves under the server's id (wire id), as its records do (fixes-storage-2)
            "SELECT coalesce(origin, id) AS id, rel, src_atom, dst_atom, note, qualifiers, confidence, created_at, "
            "agent, retired_at FROM link WHERE src_atom = ANY(%(n)s) "
            "AND dst_atom = ANY(%(n)s) ORDER BY id", {"n": list(nodes)}).fetchall()
    return [{"id": str(r["id"]), "rel": r["rel"], "src": f"atm:{r['src_atom']}", "dst": f"atm:{r['dst_atom']}",
             "note": r["note"], "qualifiers": r["qualifiers"], "confidence": r["confidence"],
             "created_at": r["created_at"].isoformat(), "agent": r["agent"],
             "retired_at": r["retired_at"].isoformat() if r["retired_at"] else None} for r in rows]


def _codes(atoms: list[dict], links: list[dict]) -> set[tuple[str, str]]:
    """Коды словарей, которыми пользуются записи подборки: (scheme, code)."""
    codes: set[tuple[str, str]] = set()
    for row in atoms:
        p = row["revision"]["payload"]
        codes.add(("kind", row["kind"]))
        for v in (p.get("content") or {}).get("values") or []:
            codes.add(("property", v["property"]))
        for q in p.get("qualifiers") or []:
            codes.add(("property", q["property"]))
        for s in p.get("sources") or []:
            for sel in s.get("selectors") or []:
                codes.add(("selector_type", sel["type"]))
    codes |= {("rel", link["rel"]) for link in links}
    return codes


def _packs_used(conn, codes: set[tuple[str, str]]) -> tuple[list[dict], list[dict]]:
    """Пакеты-владельцы кодов (concept.origin) с зависимостями по requires и понятия агентов (origin = agent).
    Пакет mine (свои виды) тянет и владельцев кодов, на которые ссылаются его шаблоны.

    Версия пакета — последняя загруженная: старые версии остаются в pack навсегда."""
    def owners(codes):
        schemes, values = [c[0] for c in sorted(codes)], [c[1] for c in sorted(codes)]
        return conn.execute("SELECT c.origin, c.data FROM concept c JOIN unnest(%s::text[], %s::text[]) "
                            "AS u(scheme, code) ON c.scheme = u.scheme AND c.code = u.code ORDER BY c.scheme, c.code",
                            (schemes, values)).fetchall()

    rows = owners(codes)
    if any(origin == mine.NAME for origin, _ in rows):
        # пакет mine едет целиком: коды, на которые ссылаются его шаблоны (классы, величины), — тоже
        rows = owners(codes | mine.refs(conn))
    agent_concepts = [data for origin, data in rows if origin == "agent"]
    names = {origin for origin, _ in rows if origin not in ("schema", "agent")} | {"core"}
    found: dict[str, dict] = {}
    while names - set(found):
        for name, version, digest, requires in conn.execute(
                "SELECT DISTINCT ON (name) name, version, digest, requires FROM pack WHERE name = ANY(%s) "
                "ORDER BY name, loaded_at DESC, version DESC", (sorted(names - set(found)),)):
            found[name] = {"name": name, "version": version, "digest": digest, "requires": requires or {}}
        missing = names - set(found)
        if missing:
            raise BundleError(f"the packs {sorted(missing)} are not loaded into the base — run prepare")
        names |= {dep for p in found.values() for dep in p["requires"]}
    if mine.NAME in found:              # версия mine — наибольшая по номеру, а не по часам загрузки (как у as_pack)
        found[mine.NAME] = mine.pack_row(conn)
    return [found[n] for n in sorted(found)], agent_concepts


def _write_jsonl(path: Path, rows: list[dict]) -> None:
    with path.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, default=_json, sort_keys=True) + "\n")


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _copy_files(conn, store, rows: list[dict], dst: Path) -> list[str]:
    """Файлы версий объектов — по digest: копия в хранилище или файл на месте (objects.locate); сверяется с digest
    базы. Файла здесь нет — версия идёт без файла (импорт это принимает), и она в ответе: «имя vN» (рецензия lost-5).
    Несовпадение digest и сбой хранилища по-прежнему отказ."""
    dst.mkdir(parents=True)
    missing: list[str] = []
    for o in rows:
        if o["kind"] != "file":
            continue
        for v in o["versions"]:
            hexdigest = v["digest"].split(":", 1)[1]
            target = dst / hexdigest
            if target.exists():
                continue
            try:
                shutil.copyfile(objects.locate(conn, store, o["id"], v["n"]), target)
            except objects.NotHere as e:
                if objects.volume_away(conn, store):
                    raise BundleError(f"obj:{o['id']} version {v['n']}: the file is not copied from the store: "
                                      f"{_reason(e)}") from e
                missing.append(f"{o.get('original_name') or 'obj:' + str(o['id'])} v{v['n']}")
                target.unlink(missing_ok=True)
                continue
            except (StoreError, objects.ObjectError, OSError) as e:
                raise BundleError(f"obj:{o['id']} version {v['n']}: the file is not copied from the store: "
                                  f"{_reason(e)}") from e
            if _sha256(target) != hexdigest:
                raise BundleError(f"obj:{o['id']} version {v['n']}: the copy in the store does not match the digest of the base")
    return missing


def _copy_packs(conn, pack_rows: list[dict], dst: Path) -> None:
    """Копии папок пакетов (packs.discover); digest папки обязан совпасть с базой. Копируются файлы .yaml и .md (с ними
    и тексты skills/) — у копии тот же digest (packs.pack_digest) и тот же дайджест прежнего вида. Пакет «Мои виды»
    (mine) живёт в базе: его папка собирается из базы (mine.write_pack) — понятия и действующие шаблоны своих видов."""
    by_name = {p.name: p for p in packs.load_packs()}
    for row in pack_rows:
        if row["name"] == mine.NAME:
            written = mine.write_pack(conn, dst / mine.NAME)
            if written.version != row["version"]:
                raise BundleError(f"pack {mine.NAME}: the version changed during the export ({row['version']} → "
                                  f"{written.version}) — export again")
            continue
        loaded = by_name.get(row["name"])
        if loaded is None or loaded.version != row["version"] or loaded.digest != row["digest"]:
            raise BundleError(f"the digest of the pack {row['name']} {row['version']} in the base does not match the pack folder "
                              f"(or the pack is not in AMEMO_PACKS) — update the base (prepare)")
        for file in sorted(p for p in loaded.path.rglob("*") if p.is_file() and p.suffix in (".yaml", ".md")):
            target = dst / row["name"] / file.relative_to(loaded.path)
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(file, target)
            except OSError as e:
                raise BundleError(f"pack {row['name']}: {file.name} is not copied: {_reason(e)}") from e


def _files(root: Path) -> list[str]:
    return sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())


def _zip(work: Path, out: Path) -> None:
    """Zip той же структуры: файлы объектов без сжатия (они и так сжаты или большие), манифест — последним."""
    names = [n for n in _files(work) if n != "manifest.json"] + ["manifest.json"]
    with zipfile.ZipFile(out, "w") as z:
        for name in names:
            stored = name.startswith("objects/")
            z.write(work / name, name, compress_type=zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED)


def _iso(value) -> str | None:
    return value.isoformat() if value is not None else None


def _splits(conn, atoms: set[uuid.UUID]) -> list[dict]:
    """splits.jsonl: every split (applied or undone) whose parent and children are all in the bundle, bound to the
    parent revision by its content_hash. A split of a parent left out — private, rejected or not selected — is left
    out with its quotes: a quote is a fragment of the parent's text and never travels without it."""
    with conn.cursor(row_factory=dict_row) as cur:
        ops = cur.execute(
            "SELECT o.id, o.parent_atom, o.parent_revision, r.content_hash, o.agent, o.reason, o.digest, o.state, "
            "o.undo_report, o.created_at, o.undone_at FROM derived_op o JOIN atom_revision r "
            "ON r.atom_id = o.parent_atom AND r.n = o.parent_revision WHERE o.parent_atom = ANY(%s) "
            "ORDER BY o.created_at, o.id", (list(atoms),)).fetchall()
        out = []
        for op in ops:
            parts = cur.execute("SELECT position, atom_id, span_start, span_end, quote FROM derived_part "
                                "WHERE op_id = %s ORDER BY position", (op["id"],)).fetchall()
            if not parts or any(p["atom_id"] not in atoms for p in parts):
                continue
            out.append({"id": str(op["id"]), "parent": f"atm:{op['parent_atom']}",
                        "parent_revision": op["parent_revision"], "parent_hash": op["content_hash"],
                        "agent": op["agent"], "reason": op["reason"], "digest": op["digest"], "state": op["state"],
                        "created_at": _iso(op["created_at"]), "undone_at": _iso(op["undone_at"]),
                        "undo_report": op["undo_report"],
                        "parts": [{"position": p["position"], "ref": f"atm:{p['atom_id']}", "start": p["span_start"],
                                   "end": p["span_end"], "quote": p["quote"]} for p in parts]})
    return out


def _molecules(conn, atoms: set[uuid.UUID]) -> list[dict]:
    """molecules.jsonl: every molecule whose current members are all in the bundle, with its history of events."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            "SELECT m.id, m.name, m.rationale, m.state, m.version, m.agent, m.created_at, "
            "array(SELECT mm.atom_id FROM molecule_member mm WHERE mm.molecule_id = m.id AND mm.removed_at IS NULL "
            "ORDER BY mm.atom_id) AS members FROM molecule m ORDER BY m.created_at, m.id").fetchall()
        out = []
        for m in rows:
            if not m["members"] or any(a not in atoms for a in m["members"]):
                continue
            events = cur.execute("SELECT version, action, detail, agent, at FROM molecule_event WHERE molecule_id = %s "
                                 "ORDER BY version", (m["id"],)).fetchall()
            out.append({"id": str(m["id"]), "name": m["name"], "rationale": m["rationale"], "state": m["state"],
                        "version": m["version"], "agent": m["agent"], "created_at": _iso(m["created_at"]),
                        "members": [f"atm:{a}" for a in m["members"]],
                        "history": [{**e, "at": _iso(e["at"])} for e in events]})
    return out


_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def _cloud_crystals(conn) -> set[uuid.UUID]:
    """Crystals that are copies of a server's crystal (with a connection row; a restored copy gets one, remote.adopt)."""
    return {r[0] for r in conn.execute("SELECT crystal FROM remote WHERE crystal IS NOT NULL").fetchall()}


def _one_version(conn, atoms: dict[uuid.UUID, dict], crystal=None) -> tuple[dict[uuid.UUID, dict], int,
                                                                             dict[str, str]]:
    """One version per record (plan of versions, part 2): records with the same wire id (coalesce(origin, id)) are
    versions of one record — the one of the chosen crystal goes into the bundle, else the personal one, else the
    first. Returns the records kept, how many versions were left out, and local id → wire id of every record and
    revision kept or left out that has one (the bundle speaks wire ids: another base knows the record by them)."""
    if not atoms:
        return atoms, 0, {}
    cloud = _cloud_crystals(conn)
    groups: dict[uuid.UUID, list[tuple[uuid.UUID, uuid.UUID]]] = {}
    for atom_id, origin, home in conn.execute("SELECT id, origin, crystal FROM atom WHERE id = ANY(%s) ORDER BY id",
                                              (list(atoms),)).fetchall():
        groups.setdefault(origin or atom_id, []).append((atom_id, home))
    kept, left_out, wire = {}, 0, {}
    for w, rows in groups.items():
        best = min(rows, key=lambda r: (r[1] != crystal, r[1] in cloud, r[0]))
        kept[best[0]] = atoms[best[0]]
        left_out += len(rows) - 1
        for atom_id, _ in rows:
            if atom_id != w:
                wire[str(atom_id)] = str(w)
    for rev_id, origin in conn.execute("SELECT id, origin FROM atom_revision WHERE atom_id = ANY(%s) "
                                       "AND origin IS NOT NULL", (list(kept),)).fetchall():
        wire[str(rev_id)] = str(origin)
    return kept, left_out, wire


def _to_wire(value, wire: dict[str, str]):
    """Local ids in any string of value (ids, references atm:…, link ends) → wire ids."""
    if not wire:
        return value
    if isinstance(value, str):
        return _UUID.sub(lambda m: wire.get(m[0], m[0]), value)
    if isinstance(value, uuid.UUID):
        return uuid.UUID(wire.get(str(value), str(value)))
    if isinstance(value, list):
        return [_to_wire(v, wire) for v in value]
    if isinstance(value, dict):
        return {k: _to_wire(v, wire) for k, v in value.items()}
    return value


def _rows_to_wire(atom_rows: list[dict], wire: dict[str, str]) -> list[dict]:
    """atoms.jsonl rows in wire ids; a revision whose body changed carries the hash of the body as written (for a
    cloud row it is the server's hash again, origin_hash)."""
    if not wire:
        return atom_rows
    out = []
    for row in atom_rows:
        new = _to_wire(row, wire)
        for before, after in zip([row["revision"], *row.get("history", [])],
                                 [new["revision"], *new.get("history", [])]):
            if after["payload"] != before["payload"]:
                after["content_hash"] = canon.content_hash(after["payload"])
        out.append(new)
    return out


def gather(conn: psycopg.Connection, selection: Selection, *, owner: str | None = None,
           leave_out: bool = False) -> tuple[dict[uuid.UUID, dict], list[dict]]:
    """Отбор и его замыкание по ссылкам тел: текущие ревизии записей (общее у подборки и заметок Markdown,
    notes_md). С проектом — и то, во что по part_of входят её объекты (атомы видов семьи object: датчик → стойка).
    Второе — записи, оставленные дома (leave_out, _closure). Пустой отбор — BundleError bundle_empty."""
    chosen = {row[0] for row in _select(conn, selection, owner)}
    if not chosen:
        raise BundleError("the selection has no records", code="bundle_empty")
    atoms, left = _closure(conn, selection, _current(conn, "atom", chosen), leave_out=leave_out)
    if _projects(selection):
        named = set(vocab.object_kinds(conn))            # объекты (бывшие сущности), как до 0029
        more = _containers(conn, {a for a, r in atoms.items() if r["code"] in named},
                           list(selection.statuses)) - set(atoms) - {_ref_uuid(item["ref"]) for item in left}
        # личное, в которое входит объект проекта, остаётся дома: связь с ним тоже не едет, и ломаться нечему
        found = {a: r for a, r in _current(conn, "atom", more).items() if selection.include_private or not _private(r)}
        if found:
            atoms, also = _closure(conn, selection, {**atoms, **found}, leave_out=leave_out)
            left += also
    if not atoms:
        raise BundleError("every record of the selection refers to atoms that cannot be exported",
                          code="bundle_blocked", blocked=[], records=left)
    return atoms, left


def export(conn: psycopg.Connection, *, store, folder: Path, selection: Selection, agent: str,
           with_files: bool = False, with_history: bool = False, with_packs: bool = False, crystal=None,
           owner: str | None = None, leave_out: bool = False,
           reading: Callable[[set[uuid.UUID]], str] | None = None) -> dict:
    options = dict(store=store, folder=folder, selection=selection, agent=agent, with_files=with_files,
                   with_history=with_history, with_packs=with_packs, crystal=crystal, owner=owner,
                   leave_out=leave_out, reading=reading)
    if crystal is None:
        return _export(conn, **options)
    with conn.transaction():
        # Pin the branch and its record graph together.
        conn.execute("LOCK TABLE atom,atom_revision,link,crystal_ontology IN SHARE MODE")
        return _export(conn, **options)


def _export(conn: psycopg.Connection, *, store, folder: Path, selection: Selection, agent: str,
            with_files: bool = False, with_history: bool = False, with_packs: bool = False, crystal=None,
            owner: str | None = None, leave_out: bool = False,
            reading: Callable[[set[uuid.UUID]], str] | None = None) -> dict:
    """Записать подборку в папку folder (или zip, если имя кончается на .zip) и вернуть манифест.

    Подборка собирается во временной папке рядом и появляется под своим именем только целиком: при ошибке
    ничего не остаётся. with_files — файлы версий из store (обязателен); with_history — все ревизии записей;
    with_packs — копии пакетов, digest которых совпал с базой. owner — чьи записи «mine» в selection.authors;
    leave_out — записи, которые ведут к личным, отклонённым или пропавшим, остаются дома, а не отказ (_closure).

    Ответ говорит и то, чего нет в записанном манифесте (told): получателю этого знать незачем."""
    folder = Path(folder)
    if folder.exists():
        raise BundleError(f"{folder.name}: already exists — a bundle is written to a new place")
    if with_files and store is None:
        raise BundleError("with_files: the object store is required (store)")
    as_zip = folder.suffix == ".zip"
    folder.parent.mkdir(parents=True, exist_ok=True)
    work = folder.parent / f".{folder.name}.{uuid7()}.part"
    work.mkdir()
    try:
        from .ontology import portable
        left: list[dict] = []
        if crystal is None:                 # карточка — в виде для отправки (cards.wire, ниже)
            atoms, left = gather(conn, selection, owner=owner, leave_out=leave_out)
        else:
            crystal = crystals.as_id(crystal)
            crystals.require_active(conn, crystal)
            if visibility.current() is not None or not agent.startswith("person:"):
                raise BundleError("a full crystal export requires the owner")
            if selection != Selection():
                raise BundleError("a full crystal export cannot have selection filters")
            with_history = True
            ids = {r[0] for r in conn.execute("SELECT id FROM atom WHERE crystal=%s", (crystal,))}
            atoms = _current(conn, "atom", ids)
            for atom_id in ids - atoms.keys():
                # All revisions were declined. Preserve the last one and its original review state.
                row = lookup.history(conn, "atom", atom_id)[-1]
                key, status, folder_, code = conn.execute("SELECT key,status,folder,kind FROM atom WHERE id=%s",
                                                          (atom_id,)).fetchone()
                atoms[atom_id] = {**row, "key": key, "status": status, "folder": folder_, "code": code}
        atoms, left_out, wire = _one_version(conn, atoms, crystal)
        atom_rows = _rows_to_wire(_record_rows(conn, "atom", atoms, with_history), wire)
        from . import cards
        if crystal is None:
            # a bundle of chosen records carries a card in its wire form (literature 10.3); the owner's full export of
            # a crystal keeps the whole body
            for row in atom_rows:
                for revision in [row["revision"], *row.get("history", [])]:
                    if isinstance(revision.get("payload"), dict):
                        body = cards.wire(revision["payload"])
                        if body != revision["payload"]:
                            # the hash names the body that leaves, and no exact string of a field left at home
                            revision["payload"], revision["content_hash"] = body, canon.content_hash(body)
                            revision.pop("signatures", None)    # they name the text at home, not this one
                            kept = {path: exact for path, exact in (revision.get("verbatim") or {}).items()
                                    if verbatim.apply(body, {path: exact}) != body}
                            if kept:
                                revision["verbatim"] = kept
                            else:
                                revision.pop("verbatim", None)
        key_rows = _key_rows(conn, atom_rows)
        with_cards = any(isinstance(rev.get("payload"), dict) and cards.is_card(rev["payload"].get("kind"),
                                                                                 rev["payload"])
                         for row in atom_rows for rev in [row["revision"], *row.get("history", [])]) \
            or any(row["revision"].get("witnesses") for row in atom_rows)   # a witness is new to a18 (lit-30b)
        if crystal is not None:
            inside = {uuid.UUID(wire.get(str(a), str(a))) for a in atoms}
            if any(_body_refs(r["payload"]) - inside for a in atom_rows for r in [a["revision"], *a["history"]]):
                raise BundleError("records in this crystal reference another crystal")
            portable.write(conn, work, crystal, atom_rows)
        link_rows = _to_wire(_links(conn, set(atoms)), wire)
        source_rows, object_ids = [], set()
        local_of = {v: k for k, v in wire.items()}
        for target, rows in (("atom", atom_rows),):
            found = lookup.revisions_sources(conn, target, [local_of.get(r["revision"]["id"], r["revision"]["id"])
                                                            for r in rows])
            for row in rows:
                for revision in [row["revision"], *row.get("history", [])]:
                    for src in revision["payload"].get("sources") or []:
                        if src.get("object"):
                            object_ids.add(_ref_uuid(src["object"]))
                    for attachment in revision["payload"].get("attachments", []):
                        object_ids.add(_ref_uuid(attachment["object"]))
                local_revision = local_of.get(row["revision"]["id"], row["revision"]["id"])
                for s in found.get(uuid.UUID(local_revision), []):
                    source_rows.append({"revision_id": row["revision"]["id"], "target": target, **s})
                    object_ids.add(_ref_uuid(s["object"]))
        source_rows = _to_wire(source_rows, wire)
        # logical_paths (names of folders under the documents folder, such as names of clients) no longer leave in a
        # bundle (literature 10.2); an older bundle with them is still read, and lookup.get_object still gives them here
        object_rows = [{**{k: v for k, v in lookup.get_object(conn, o).items() if k != "logical_paths"},
                        "status": lookup.object_status(conn, o)} for o in sorted(object_ids)]
        pack_rows, concept_rows = _packs_used(conn, set() if crystal is not None else _codes(atom_rows, link_rows))
        base_id = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
        if base_id is None:
            raise BundleError("the base has no base_id — run prepare")
        split_rows, molecule_rows = _to_wire(_splits(conn, set(atoms)), wire), _to_wire(_molecules(conn, set(atoms)),
                                                                                        wire)
        for name, rows in zip(PARTS + DERIVED_PARTS, (atom_rows, link_rows, object_rows, source_rows,
                                                      concept_rows, split_rows, molecule_rows)):
            _write_jsonl(work / name, rows)
        if key_rows:                                    # only with signatures: a bundle without them stays as it was
            _write_jsonl(work / KEYS_PART, key_rows)
        missing = _copy_files(conn, store, object_rows, work / "objects" / "sha256") if with_files else []
        if with_packs:
            _copy_packs(conn, pack_rows, work / "packs")
        if reading:
            html = reading(set(atoms))
            if with_files:
                (work / "report.html").write_text(html, encoding="utf-8")
        manifest = {"format": FORMAT_CARDS if with_cards else FORMAT, "created_at": datetime.now(timezone.utc).isoformat(),
                    "base_id": base_id[0],
                    "agent": agent, "amem_version": __version__, "selection": selection.as_json(),
                    "packs": [packs.as_released(row) for row in pack_rows],
                    "counts": {"atoms": len(atom_rows), "links": len(link_rows),
                               "objects": len(object_rows), "sources": len(source_rows),
                               "concepts": len(concept_rows), "splits": len(split_rows),
                               "molecules": len(molecule_rows),
                               # versions of the same record in other crystals, left out (one version per record)
                               **({"left_out": left_out} if left_out else {})},
                    "parts": {name: _sha256(work / name) for name in _files(work)},
                    "with_files": with_files, "with_history": with_history, "with_packs": with_packs}
        try:
            model_v1.BundleManifest.model_validate(manifest)
        except ValidationError as e:
            raise BundleError(f"the manifest of the bundle did not pass the schema: {e}") from e
        # манифест — последним: подборка без него не считается записанной
        (work / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
        if as_zip:
            part = work.with_name(work.name + ".zip")
            try:
                _zip(work, part)
                os.replace(part, folder)
            finally:
                part.unlink(missing_ok=True)
        else:
            work.rename(folder)
    finally:
        if work.exists():
            shutil.rmtree(work)
    warnings = []
    if left_out:
        warnings.append(f"{left_out} other versions of records in the bundle (the same record in another crystal) "
                        "are left out: a bundle holds one version per record")
    return {**manifest, **told(missing, left, warnings)}


NAMES_SHOWN = 20


def told(missing: list[str], left: list[dict], warnings: list[str] | None = None) -> dict:
    """Что ответ экспорта говорит сверх записанного манифеста: чего в файле нет. missing — файлы «имя vN», которых нет
    на месте: строка warnings, их число и первые имена, без версий («Не найдено: N» под «Приложить файлы», lit-31);
    left — записи, оставленные дома (leave_out)."""
    warnings, out = [*(warnings or [])], {}
    if missing:
        warnings.append(f"{len(missing)} files are not here and are left out: {', '.join(missing)}")
        names = dict.fromkeys(name.rpartition(" v")[0] for name in missing)
        out |= {"missing_files": len(missing), "missing_names": list(names)[:NAMES_SHOWN]}
    return {**out, **({"left": left} if left else {}), **({"warnings": warnings} if warnings else {})}


@contextlib.contextmanager
def opened(path: Path, *, tmp_dir: Path | None = None):
    """Корень подборки: папка как есть, zip — распакованный во временную папку в tmp_dir (по умолчанию —
    системная временная), удаляется на выходе."""
    path = Path(path)
    if path.suffix != ".zip":
        yield path
        return
    with tempfile.TemporaryDirectory(prefix="amemo-bundle-", dir=tmp_dir) as tmp:
        _extract(path, Path(tmp))
        yield Path(tmp)


WINDOWS_BAD = str.maketrans(':<>|"?*', "_______")


def member_parts(name: str, *, windows: bool = os.name == "nt") -> list[str]:
    """Parts of the target path of a zip entry, cleaned as zipfile.extractall cleans them: no drive, no empty, '.'
    or '..' part; on Windows : < > | " ? * become _ and trailing dots and spaces go."""
    if windows:
        name = ntpath.splitdrive(name.replace("/", "\\"))[1]
        parts = [p.translate(WINDOWS_BAD).rstrip(". ") for p in name.split("\\")]
    else:
        parts = name.split("/")
    return [p for p in parts if p not in ("", ".", "..")]


def unique_parts(parts: list[str], taken: set[str], *, fold: bool) -> list[str]:
    """parts, with a suffix on the file name when the same path was already written (case-insensitive where the
    file system is): two entries never meet and the archive is not refused."""
    key = "/".join(parts).casefold() if fold else "/".join(parts)
    n = 1
    result = parts
    while key in taken:
        n += 1
        stem, dot, ext = parts[-1].rpartition(".")
        last = f"{stem} ({n}){dot}{ext}" if stem else f"{parts[-1]} ({n})"
        result = [*parts[:-1], last]
        key = "/".join(result).casefold() if fold else "/".join(result)
    taken.add(key)
    return result


def _extract(path: Path, dest: Path) -> None:
    fold = os.name == "nt" or sys.platform == "darwin"
    base = os.path.abspath(dest)
    try:
        with zipfile.ZipFile(path) as z:
            members = z.infolist()
            _check_zip(path, members)             # до распаковки: ни байта на диск из вредного архива
            total = 0
            taken: set[str] = set()
            for m in members:
                parts = member_parts(m.filename)
                if not parts:
                    continue
                if not m.is_dir():
                    parts = unique_parts(parts, taken, fold=fold)
                target = dest.joinpath(*parts)
                if os.path.commonpath([base, os.path.abspath(target)]) != base:
                    raise BundleError(f"{path.name}: {m.filename} points outside the archive folder")
                try:
                    if m.is_dir():
                        target.mkdir(parents=True, exist_ok=True)
                        continue
                    target.parent.mkdir(parents=True, exist_ok=True)
                    written = 0
                    # считаются байты, что действительно распакованы, а не объявленный размер
                    with z.open(m) as src, open(target, "xb") as out:
                        while chunk := src.read(1 << 20):
                            written += len(chunk)
                            total += len(chunk)
                            if written > m.file_size or total > MAX_UNPACKED:
                                raise BundleError(f"{path.name}: {m.filename} unpacks to more than it declares")
                            out.write(chunk)
                except (OSError, RuntimeError, NotImplementedError, EOFError, zlib.error) as e:
                    raise BundleError(f"{path.name}: {m.filename}: {_reason(e)}") from e
    except (OSError, zipfile.BadZipFile) as e:
        raise BundleError(f"{path.name}: not readable as zip: {_reason(e)}") from e


def unpack(path: Path, dest: Path) -> Path:
    """Распаковать zip подборки в новую папку dest (с теми же проверками архива, что у opened) и вернуть её:
    так служба распаковывает загрузку один раз — для inspect и import_. Отказ — BundleError, dest не остаётся."""
    dest = Path(dest)
    dest.mkdir()
    try:
        _extract(Path(path), dest)
    except BaseException:
        shutil.rmtree(dest, ignore_errors=True)
        raise
    return dest


def _check_zip(path: Path, members: list[zipfile.ZipInfo]) -> None:
    """Имена, ссылки и размеры записей архива: вредное — BundleError, не полагаясь на чистку extractall."""
    if len(members) > MAX_MEMBERS:
        raise BundleError(f"{path.name}: {len(members)} entries in the archive — over the limit of {MAX_MEMBERS}")
    total = 0
    for m in members:
        name = m.filename
        parts = PurePosixPath(name).parts
        if (not name or "\\" in name or "\0" in name or name.startswith("/") or ".." in parts
                or (len(name) > 1 and name[1] == ":")):
            raise BundleError(f"{path.name}: a name that is not allowed in the archive {name!r}")
        if m.flag_bits & 0x1:
            raise BundleError(f"{path.name}: {name} is encrypted, a bundle is not")
        if m.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise BundleError(f"{path.name}: {name} uses a compression method amemo does not read")
        kind = (m.external_attr >> 16) & 0o170000
        if kind == 0o120000:
            raise BundleError(f"{path.name}: {name} is a symbolic link, a bundle has none")
        if kind not in (0, 0o100000, 0o040000):
            raise BundleError(f"{path.name}: {name} is a special file, a bundle has none")
        total += m.file_size
        if total > MAX_UNPACKED:
            raise BundleError(f"{path.name}: the unpacked size is over the limit of {MAX_UNPACKED} bytes")
        if m.file_size > RATIO_FROM and m.file_size > MAX_RATIO * max(m.compress_size, 1):
            raise BundleError(f"{path.name}: {name} is compressed over {MAX_RATIO}:1 — looks like a zip bomb")


def _manifest(root: Path, label: Path) -> dict:
    try:
        manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise BundleError(f"{label.name}: no manifest.json — this is not a bundle, or it was not written to the end") from None
    except (OSError, ValueError) as e:
        raise BundleError(f"{label.name}/manifest.json: not readable: {_reason(e)}") from e
    if not isinstance(manifest, dict) or manifest.get("format") not in READABLE:
        got = manifest.get("format") if isinstance(manifest, dict) else None
        raise BundleError(f"{label.name}: the format is {got!r}, {' or '.join(READABLE)} is expected")
    try:
        model_v1.BundleManifest.model_validate(manifest)
    except ValidationError as e:
        raise BundleError(f"{label.name}/manifest.json: {e}") from e
    if not isinstance(manifest["parts"], dict):
        raise BundleError(f"{label.name}/manifest.json: parts is not a mapping")
    for name in manifest["parts"]:
        p = PurePosixPath(name)
        if not isinstance(name, str) or p.is_absolute() or ".." in p.parts or name == "manifest.json":
            raise BundleError(f"{label.name}/manifest.json: a part path that is not allowed {name!r}")
    return manifest


def _damaged(root: Path, manifest: dict) -> list[str]:
    """Части, которых нет или чей sha256 не совпал с манифестом; файлы объектов сверяются и по имени (digest)."""
    required = PARTS_V1 if manifest.get("format") == "amem.bundle/1" else PARTS
    out = {name for name in required if name not in manifest["parts"]}     # обязательные части — всегда
    for name, digest in manifest["parts"].items():
        file = root / name
        if not file.is_file() or _sha256(file) != digest:
            out.add(name)
        elif name.startswith("objects/sha256/") and PurePosixPath(name).name != digest:
            out.add(name)
    return sorted(out)


def inspect(path: Path, *, tmp_dir: Path | None = None) -> dict:
    """Манифест и сверка частей без базы: манифест + ok, damaged (части с ошибкой), unexpected (файлы вне parts).
    zip распаковывается во временную папку в tmp_dir (opened).

    Неверный формат или манифест — BundleError; повреждённая часть — не исключение, а damaged."""
    path = Path(path)
    with opened(path, tmp_dir=tmp_dir) as root:
        manifest = _manifest(root, path)
        damaged = _damaged(root, manifest)
        unexpected = [n for n in _files(root) if n != "manifest.json" and n not in manifest["parts"]]
    return {**manifest, "ok": not damaged, "damaged": damaged, "unexpected": unexpected}


# --- импорт (разд. 4.3) ---

TRUST = ("keep", "review")
ORIGIN = ("origin_base", "origin_revision_hash", "origin_agent")       # поля provenance, которые пишет импорт
RETIRED = ("deprecated", "superseded")
TRUSTED = ("verified", "auto_verified")      # проверенное в чужой базе: сохраняется, только если вливает человек
CONCEPT_SCHEMES = ("property",)              # понятия агентов, которые импорт добавляет (величины, разд. 4.1)
SHAKY = ("fuzzy", "not_found", "unresolved", "no_text", "error")     # итоги своей сверки — предупреждение
UNCONFIRMED = ("fuzzy", "not_found", "no_file")   # своя сверка атома не подтвердила место — запись на проверку
_NAME = re.compile(r"@b\d+")
PACK_CONFLICT = "bundle_pack_conflict"   # свой вид подборки (packs/mine) с тем же кодом и другим содержимым
# коды отказа импорта без своего CheckCode: в отчёт amem.check/1 они не попадают, это коды BundleError.code
DAMAGED = "bundle_damaged"          # нет части или sha256 не совпал с манифестом
LEVEL1 = "bundle_level1"            # тела не прошли уровень 1 (details["report"] — отчёт amem.check/1)

SourceKey = tuple[str, int]                  # (obj:<UUID>, номер версии)


@dataclass
class Imported:
    """Ответ импорта: пакет изменений (None — ничего не записано: dry_run или всё совпало), счётчики по действиям
    (created, unchanged, pending, skipped; links — новые связи; objects — новые объекты), пункты очереди,
    предупреждения, коллизии ключей и id связей (только у dry_run: без него коллизия — отказ), отчёт уровня 1
    (amem.check/1; у dry_run — всегда, иначе при записи он без ошибок), complete — очередь пуста и отказа нет, и
    kinds — коды своих видов (пакет mine подборки), которых в базе не было: импорт их добавил (у dry_run — добавит);
    тогда же в counts есть kinds — их число."""
    changeset_id: uuid.UUID | None
    counts: dict[str, int]
    queued: list[dict] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    collisions: list[str] = field(default_factory=list)
    report: dict | None = None
    complete: bool = True
    kinds: list[str] = field(default_factory=list)


@dataclass
class _Rec:
    """Запись подборки и решение о ней: действие, тело для записи (None — писать нечего), статус новой записи,
    причины пунктов очереди, итоги своей сверки (до транзакции записи: (position, verdict, page, anchor) и
    источники атома с итогом из UNCONFIRMED), ревизия после commit."""
    target: Target
    row: dict
    record_id: uuid.UUID
    action: str = ""
    body: dict | None = None
    status: str | None = None
    reasons: list[tuple[str, dict]] = field(default_factory=list)
    checks: list[tuple[int, str, int | None, str | None]] = field(default_factory=list)
    unconfirmed: list[dict] = field(default_factory=list)
    witnessed: set[int] = field(default_factory=set)     # no_file whose quote a witness of the bundle found (lit-30b)
    revision: records.Revision | None = None
    legacy: bool = False                 # строка entities.jsonl подборки amem.bundle/1: тело amem.entity/1
    origin: uuid.UUID | None = None      # wire id of a record only a cloud copy has here: a personal one is created
    # every cloud row with that wire id and its crystal (version_pair, found import): one pair per crystal
    cloud: list[tuple[uuid.UUID, uuid.UUID]] | None = None

    @property
    def ref(self) -> str:
        return f"{PREFIX[self.target]}:{self.record_id}"


def _v1_entity_row(row: dict) -> dict:
    """Строка entities.jsonl подборки amem.bundle/1 → строка атома: тот же id, kind из entity_class; ревизии — как
    есть (amem.entity/1): хэш сверяется с телом подборки, а пишется тело в форме атома (_plan_record)."""
    out = {k: v for k, v in row.items() if k != "entity_class"}
    if "kind" not in row:
        out["kind"] = row.get("entity_class")
    return out


def _read_jsonl(root: Path, name: str) -> list[dict]:
    rows = []
    for i, line in enumerate((root / name).read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except ValueError as e:
            raise BundleError(f"{name}: line {i} is not JSON: {e}") from e
        if not isinstance(row, dict):
            raise BundleError(f"{name}: line {i} is not a JSON object")
        rows.append(row)
    return rows


def _optional_jsonl(root: Path, manifest: dict, name: str) -> list[dict]:
    """An optional part (DERIVED_PARTS): its rows, or none for a bundle written before it."""
    return _read_jsonl(root, name) if name in manifest["parts"] else []


def install_packs(conn, manifest: dict, root: Path, folder: Path) -> list[str]:
    """Поставить недостающие пакеты видов, которые лежат в подборке (packs/<имя>, with_packs): копия — в
    packs.installed_root(), затем db.load_vocab. Ставится пакет, которого нет в базе или который загружен другой
    версией не из AMEMO_PACKS (явная настройка главнее); содержимое сверяется с digest манифеста, весь набор — с
    правилами load_packs. Ответ — «имя версия» поставленных; нечего ставить — пустой список. Отказ — BundleError,
    и прежние каталоги пакетов возвращаются на место."""
    from . import db

    have = {(n, v): d for n, v, d in conn.execute("SELECT name, version, digest FROM pack")}
    explicit = {packs.manifest_name(Path(p)) for p in os.environ.get("AMEMO_PACKS", "").split(os.pathsep) if p}
    todo: list[tuple[str, str, Path]] = []
    for p in manifest["packs"]:
        name, version, digest = p.get("name"), p.get("version"), p.get("digest")
        if not isinstance(name, str) or name in ("core", mine.NAME) or have.get((name, version)) == digest \
                or (have.get((name, version)) is not None and _same_on_disk(name, version, digest)):
            continue
        src = root / "packs" / name
        if name in explicit or not (src / "pack.yaml").is_file() or not re.fullmatch(r"[a-z0-9_]+", name):
            continue
        try:
            loaded = packs.load_pack(src)
        except packs.PackError as e:
            raise BundleError(f"{folder.name}: the pack {name} of the bundle does not load: {e}") from e
        if (loaded.name, loaded.version) != (name, version) or digest not in (loaded.digest, loaded.legacy_digest):
            raise BundleError(f"{folder.name}: the pack {name} of the bundle does not match the manifest (version or digest)")
        todo.append((name, version, src))
    if not todo:
        return []
    target = packs.installed_root()
    current = [d for d in packs.discover() if packs.manifest_name(d) not in {n for n, _, _ in todo}]
    try:
        packs.load_packs([*current, *(src for _, _, src in todo)])
    except packs.PackError as e:
        raise BundleError(f"{folder.name}: packs of the bundle do not fit the loaded ones: {e}") from e
    target.mkdir(parents=True, exist_ok=True)
    moved: list[tuple[Path, Path | None]] = []
    try:
        for name, _, src in todo:
            dst, old = target / name, None
            tmp = target / f".{name}.{uuid7()}.part"
            shutil.copytree(src, tmp)
            if dst.exists():
                old = target / f".{name}.{uuid7()}.old"
                os.replace(dst, old)
            os.replace(tmp, dst)
            moved.append((dst, old))
        db.load_vocab(conn)
    except BaseException as e:
        for dst, old in reversed(moved):
            shutil.rmtree(dst, ignore_errors=True)
            if old is not None:
                os.replace(old, dst)
        for part in target.glob(".*.part"):
            shutil.rmtree(part, ignore_errors=True)
        if isinstance(e, (OSError, packs.PackError)) or type(e).__name__ == "MigrationError":
            raise BundleError(f"{folder.name}: packs of the bundle are not installed: {_reason(e)}") from e
        raise
    for _, old in moved:
        if old is not None:
            shutil.rmtree(old, ignore_errors=True)
    return [f"{name} {version}" for name, version, _ in todo]


def _same_on_disk(name, version, digest) -> bool:
    """Дайджест из манифеста — то же содержимое, что у загружаемого сейчас пакета name той же версии (packs.same_content):
    подборки до 0.1.0a17 записали дайджест прежнего вида, с текстами skills/."""
    if not isinstance(digest, str):
        return False
    for path in packs.discover():
        if packs.manifest_name(path) != name:
            continue
        try:
            loaded = packs.load_pack(path)
        except packs.PackError:
            return False
        return loaded.version == version and packs.same_content(loaded, digest)
    return False


def _older_core(version, loaded) -> bool:
    """Ядро подборки старше загруженного в базе: новое ядро содержит всё прежнего — 2.x всё из 1.x (классы сущностей —
    виды семьи object, спецификация objects-as-atoms, разд. 4.6), 2.1.0 — всё из 2.0.0 и ещё naming и merged_into
    (спецификация дубликатов), 2.2.0 — всё из 2.1.0 и ещё селектор part, 2.2.x — те же коды
    (packs.SAME_CODES). Подборки прежних выпусков принимаются; коды, которых нет, отвергнет уровень 1."""
    from packaging.version import InvalidVersion, Version
    try:
        return isinstance(version, str) and isinstance(loaded, str) and Version(version) < Version(loaded)
    except InvalidVersion:
        return False


def _check_packs(conn, manifest: dict, root: Path, folder: Path) -> list[tuple]:
    """Пакеты подборки загружены с теми же name, version, digest; иначе — отказ со списком и подсказкой. Ядро
    подборки прежнего выпуска принимает загруженное более новое ядро (_older_core).

    Пакет «Мои виды» (mine) живёт в базе, а не в AMEMO_PACKS: с папкой packs/mine/ (with_packs) его виды
    сверяются с базой по содержимому, и ответ — эти виды (mine.read_pack) для _plan_mine; без папки он есть, если в
    базе была версия mine с тем же digest (та же база или те же свои виды)."""
    have = {(n, v): d for n, v, d in conn.execute("SELECT name, version, digest FROM pack")}
    latest = dict(conn.execute("SELECT DISTINCT ON (name) name, version FROM pack "
                               "ORDER BY name, loaded_at DESC, version DESC").fetchall())
    missing, names, pack_names = [], [], []
    kinds: list[tuple] = []
    for p in manifest["packs"]:
        if not isinstance(p, dict):
            raise BundleError(f"{folder.name}/manifest.json: the pack {p!r} is not an object")
        name, version, digest = p.get("name"), p.get("version"), p.get("digest")
        got = have.get((name, version))
        if got is not None and (got == digest or _same_on_disk(name, version, digest)):
            continue                     # подборка прежней версии несёт дайджест прежнего вида (с текстами skills/)
        if name == "core" and _older_core(version, latest.get("core")):
            continue                     # новое ядро содержит всё прежнего (_older_core)
        if packs.SAME_CODES.get((name, latest.get(name))) == (version, digest):
            continue                     # загружен пакет с новыми словами и кодами этого выпуска
        if name == mine.NAME:
            if (root / "packs" / mine.NAME / "pack.yaml").is_file():
                try:
                    kinds = mine.read_pack(root / "packs" / mine.NAME)
                except mine.MineError as e:
                    raise BundleError(f"{folder.name}: {e}") from e
                continue
            if digest in {d for (n, _), d in have.items() if n == mine.NAME}:
                continue
            pack_names.append(name)
            missing.append(f"{name} {version} (own kinds of the source crystal: export the bundle with packs — "
                           f"with_packs)")
            continue
        why = ("loaded with another digest" if got is not None else
               f"version {latest[name]} is loaded" if name in latest else "not loaded")
        if isinstance(name, str):
            pack_names.append(name)
        missing.append(f"{name} {version} ({why})")
        names.append(name)
    if not missing:
        return kinds
    bundled = [n for n in names if isinstance(n, str) and (root / "packs" / n / "pack.yaml").is_file()]
    if not names:                                        # недостаёт только своих видов: AMEMO_PACKS не поможет
        raise BundleError("packs of the bundle are not loaded: " + "; ".join(missing), code="bundle_pack_missing",
                          missing=missing, pack_names=pack_names)
    if bundled and folder.suffix == ".zip":
        hint = "; the packs are in the bundle (packs/): unpack it, add their folders to AMEMO_PACKS and run prepare"
    elif bundled:
        hint = (f"; the packs are in the bundle {folder.name}: add to AMEMO_PACKS its folders "
                f"{', '.join('packs/' + n for n in bundled)} and run prepare")
    else:
        hint = "; add the pack folders to AMEMO_PACKS and run prepare"
    raise BundleError("packs of the bundle are not loaded: " + "; ".join(missing) + hint, code="bundle_pack_missing",
                      missing=missing, pack_names=pack_names)


def _check_hash(payload, content_hash, where: str) -> None:
    """Хэш тела совпадает с content_hash ревизии: иначе подборка повреждена или изменена после экспорта."""
    if not isinstance(payload, dict) or not isinstance(content_hash, str):
        raise BundleError(f"{where}: a revision without a body or a hash")
    try:
        same = canon.content_hash(payload) == content_hash
    except canon.CanonError as e:
        raise BundleError(f"{where}: the body of the revision does not reduce to the canonical form: {e}") from e
    if not same:
        raise BundleError(f"{where}: content_hash does not match the body of the revision — the bundle is damaged or "
                          "was changed after the export")


def _person_ref(value, where: str) -> dict | None:
    """Человек строки подборки (amem.bundle/3): {uid, name} или null; иное — BundleError."""
    if value is None:
        return None
    try:
        if not isinstance(value, dict):
            raise TypeError("not an object")
        uid = str(uuid.UUID(value["uid"]))
    except (KeyError, TypeError, ValueError, AttributeError) as e:
        raise BundleError(f"{where}: the person {value!r} is not {{uid, name}} ({e})") from None
    name = value.get("name")
    if name is not None and not isinstance(name, str):
        raise BundleError(f"{where}: the name of the person {uid} is not a string")
    return {"uid": uid, "name": name}


def _people(row: dict) -> list[dict | None]:
    """Люди строки записи: автор и люди всех ревизий (проверены _check_row)."""
    return [_person_ref(row.get("author_person"), ""),
            *(_person_ref(r.get("person"), "") for r in [row["revision"], *(row.get("history") or [])])]


def _check_row(target: Target, row: dict, part: str) -> uuid.UUID:
    """Строка записи подборки: id, статус, ревизия с телом; хэши текущей ревизии и ревизий истории сходятся."""
    try:
        record_id = uuid.UUID(row["id"])
        rev = row["revision"]
        if not isinstance(rev["id"], str):
            raise TypeError("a revision without an id")
        history = row.get("history") or []
        if not isinstance(history, list) or not all(isinstance(h, dict) for h in history):
            raise TypeError("history is not a list of revisions")
    except (KeyError, TypeError, ValueError, AttributeError) as e:
        raise BundleError(f"{part}: record {row.get('id')!r} — an incomplete line ({e})") from e
    ref = f"{PREFIX[target]}:{record_id}"
    author = row.get("author")
    if author is not None and not (isinstance(author, str) and _AGENT.fullmatch(author)):
        raise BundleError(f"{part}: {ref}: the author {author!r} is not person:<name> or model:<name>")
    if row.get("status") not in STATUSES:
        raise BundleError(f"{part}: {ref}: the status {row.get('status')!r} is not in the list")
    _person_ref(row.get("author_person"), f"{part}: {ref}: author_person")
    for r in [rev, *history]:
        _person_ref(r.get("person"), f"{part}: {ref}: revision {r.get('n')}")
    _check_hash(rev.get("payload"), rev.get("content_hash"), f"{part}: {ref}")
    for r in [rev, *history]:
        if "credit" in r:
            try:
                credits.validate(r["credit"])
            except ValueError as exc:
                raise BundleError(f"{part}: {ref}: {exc}") from exc
        exact = r.get("verbatim")
        if exact is not None and not (isinstance(exact, dict) and all(
                isinstance(k, str) and isinstance(v, str) for k, v in exact.items())):
            raise BundleError(f"{part}: {ref}: verbatim of revision {r.get('n')} is not an object of strings")
    for h in history:
        _check_hash(h.get("payload"), h.get("content_hash"), f"{part}: {ref}: history, revision {h.get('n')}")
    return record_id


def _swap(value, mapping: dict[str, str]):
    """Тело с заменой ссылок-строк по mapping (atm:/ent:<UUID> → @имя)."""
    if isinstance(value, str):
        return mapping.get(value, value)
    if isinstance(value, list):
        return [_swap(v, mapping) for v in value]
    if isinstance(value, dict):
        return {k: _swap(v, mapping) for k, v in value.items()}
    return value


def _map_sources(payload: dict, vmap: dict[SourceKey, SourceKey]) -> dict:
    """Map the pinned versions of both cited and supplemental objects to their local versions."""
    if not vmap:
        return payload
    result = dict(payload)
    for name in ("sources", "attachments"):
        if not payload.get(name):
            continue
        out = []
        for source in payload[name]:
            key = (source.get("object"), source.get("object_version")) if isinstance(source, dict) else None
            to = vmap.get(key)
            out.append({**source, "object": to[0], "object_version": to[1]} if to else source)
        result[name] = out
    return result


def _without_origin(payload: dict) -> dict:
    """Тело без полей происхождения, которые дописывает импорт: то же содержание, что в базе-источнике."""
    provenance = {k: v for k, v in (payload.get("provenance") or {}).items() if k not in ORIGIN}
    body = {k: v for k, v in payload.items() if k != "provenance"}
    return {**body, "provenance": provenance} if provenance else body


def _referenced(recs: list["_Rec"]) -> set[SourceKey]:
    """Версии объектов, на которые ссылаются источники записей подборки."""
    out = set()
    for r in recs:
        payload = r.row["revision"]["payload"]
        for s in [*(payload.get("sources") or []), *(payload.get("attachments") or [])]:
            if isinstance(s, dict) and isinstance(s.get("object"), str) and isinstance(s.get("object_version"), int):
                out.add((s["object"], s["object_version"]))
    return out


def _local_versions(conn, o: dict) -> dict[int, tuple[uuid.UUID, int]]:
    """Версии объекта подборки, которые база знает под другим id: файл — по digest версии; страница сайта
    и переписка — объект с тем же адресом или названием, версия с тем же номером."""
    kind = o.get("kind")
    versions = [v for v in o.get("versions") or [] if isinstance(v, dict) and isinstance(v.get("n"), int)]
    found: dict[int, tuple[uuid.UUID, int]] = {}
    if kind == "file":
        for v in versions:
            if isinstance(v.get("digest"), str):
                row = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s "
                                   f"ORDER BY {objects.personal_first(conn)} LIMIT 1",
                                   (v["digest"],)).fetchone()
                if row is not None:
                    found[v["n"]] = (row[0], row[1])
        return found
    column = {"web": "url", "message": "original_name"}.get(kind)
    value = o.get(column) if column else None
    if not isinstance(value, str) or not value.strip():
        return found
    row = conn.execute(f"SELECT id FROM object WHERE kind = %s AND {column} = normalize(%s, NFC)",
                       (kind, value.strip())).fetchone()
    if row is not None:
        have = {n for (n,) in conn.execute("SELECT n FROM object_version WHERE object_id = %s", (row[0],))}
        found = {v["n"]: (row[0], v["n"]) for v in versions if v["n"] in have}
    return found


def _known(conn, store, object_id: uuid.UUID, o: dict, files: dict[str, Path]) -> bool:
    """Объект базы, которому подборка ничего не добавляет: все версии есть с тем же digest, все пути записаны,
    байты файлов подборки уже здесь — копия или файл на месте (objects.locate). Его adopt не нужен: повтор той же подборки не берёт исключительную
    блокировку объектов вовсе."""
    have = dict(conn.execute("SELECT n, digest FROM object_version WHERE object_id = %s", (object_id,)).fetchall())
    versions = o.get("versions") or []
    if not all(isinstance(v, dict) and v.get("n") in have and have[v["n"]] == v.get("digest") for v in versions):
        return False                    # новая версия или расхождение digest — решает adopt (с отказом при расхождении)
    paths = sorted({unicodedata.normalize("NFC", p) for p in o.get("logical_paths") or [] if isinstance(p, str)})
    if paths and conn.execute("SELECT count(*) FROM object_path WHERE path = ANY(%s)",
                              (paths,)).fetchone()[0] < len(paths):
        return False
    with_copy = [v["n"] for v in versions if o.get("kind") == "file" and v.get("digest") in files]
    return all(objects._find(conn, store, object_id, n)[0] is not None for n in with_copy)


def _plan_objects(conn, store, rows: list[dict], referenced: set[SourceKey], files: dict[str, Path],
                  warnings: list[str]) -> tuple[list[dict], dict[SourceKey, SourceKey], int, list[tuple]]:
    """Объекты подборки: что принимать (adopt), какие источники перевести на локальные объекты и сколько новых.
    Известный объект без новых версий, путей и копий не принимается заново (_known).

    Объект, известный базе под другим id (тот же файл по digest, тот же адрес сайта или название переписки), — тот же
    источник: ссылки на него переводятся на локальный (предупреждение), иначе уникальные индексы отвергли бы его.
    Совпадение частичное — не все версии, на которые ссылаются источники, найдены, или они ведут на разные
    локальные объекты — отказ bundle_object_conflict: молча принять второй экземпляр документа нельзя.

    Nothing is written here (it runs at dry_run too). The fourth item lists (local object, n, digest, name) of
    versions taken as local whose bytes came in the bundle and are not here: the caller keeps them (second reading
    r2-readers-1-bundle)."""
    adopt, vmap, new, keep = [], {}, 0, []
    for o in rows:
        try:
            object_id = objects.object_uuid(o.get("id", ""))
        except ValueError as e:
            raise BundleError(f"objects.jsonl: object {o.get('id')!r}: {e}") from e
        ref = f"obj:{object_id}"
        record = {k: v for k, v in o.items() if k != "status"}
        if conn.execute("SELECT 1 FROM object WHERE id = %s", (object_id,)).fetchone() is not None:
            if not _known(conn, store, object_id, o, files):
                adopt.append(record)
            continue
        found = _local_versions(conn, o)
        if not found:
            adopt.append(record)
            new += 1
            continue
        targets = sorted({oid for oid, _ in found.values()})
        lost = sorted(n for r, n in referenced if r == ref and n not in found)
        if len(targets) > 1 or lost:
            why = (f"versions lead to different local objects {', '.join(f'obj:{t}' for t in targets)}"
                   if len(targets) > 1 else f"no local versions {lost} that sources refer to")
            raise BundleError(f"{ref}: the object of the bundle matched the crystal only in part — {why}",
                              code="bundle_object_conflict", object=ref, local=[f"obj:{t}" for t in targets], lost=lost)
        digests = {v.get("n"): v.get("digest") for v in o.get("versions") or [] if isinstance(v, dict)}
        for n, (oid, m) in found.items():
            vmap[(ref, n)] = (f"obj:{oid}", m)
            digest = digests.get(n)
            if o.get("kind") == "file" and digest in files:
                try:
                    here = objects._find(conn, store, oid, m)[0]
                except (objects.ObjectError, StoreError, OSError):
                    here = None
                if here is None:
                    keep.append((oid, m, digest, o.get("original_name") or files[digest].name))
        what = o.get("url") or o.get("original_name") or ""
        others = sorted(n for n in (v.get("n") for v in o.get("versions") or [] if isinstance(v, dict))
                        if n not in found)
        warnings.append(f"{ref}: {o.get('kind')} {what!r} is already in the crystal as obj:{targets[0]} — sources of the bundle "
                        "refer to it" + (f"; versions {others}, which sources do not refer to and the "
                                               "crystal does not have, are not carried over" if others else ""))
    return adopt, vmap, new, keep


_AGENT = re.compile(r"(person|model):[a-z0-9_.-]+")


def _original_author(row: dict) -> str | None:
    """Original author of a bundle record. A bundle written before the author field credits only a revision 1
    agent (the shown revision or the history), never a later editor; otherwise the author is unknown."""
    if "author" in row:
        return row["author"]
    for rev in [row["revision"], *(row.get("history") or [])]:
        if rev.get("n") == 1:
            return rev.get("agent")
    return None


def _local_ids(conn, recs: list[_Rec], crystal=None) -> dict[str, str]:
    """Records of the bundle by wire id → the version this import writes to (plan of versions, part 2): the personal
    version (id or origin equal to the wire id, outside a cloud crystal; the chosen crystal first), else — when only a
    cloud copy has the record — a new personal record with a local id and origin (the guarded cloud row is never
    touched), else the wire id itself. Sets rec.record_id; returns wire id → local id where they differ."""
    cloud = _cloud_crystals(conn)
    target = crystal or conn.execute("SELECT amemo_main_crystal()").fetchone()[0]
    out: dict[str, str] = {}
    for rec in recs:
        w = rec.record_id
        rows = conn.execute("SELECT id, crystal FROM atom WHERE id = %(w)s OR origin = %(w)s ORDER BY id",
                            {"w": w}).fetchall()
        mine = sorted((r for r in rows if r[1] not in cloud), key=lambda r: (r[1] != target, r[0]))
        if mine:
            local = mine[0][0]
        elif rows:
            local = uuid7()
            # a pair with each crystal that holds the record, not only the first (exchange-r4-4)
            rec.origin, rec.cloud = w, [(r[0], r[1]) for r in rows]
        else:
            local = w
        rec.record_id = local
        if local != w:
            out[str(w)] = str(local)
    return out


def _local_links(conn, rows: list[dict], ids: dict[str, str]) -> list[dict]:
    """Links of the bundle in local ids: the ends as _local_ids mapped them, the id of the personal link with this
    wire id (its id or origin), and a new id when only a link of a cloud copy holds it (that row is not touched)."""
    cloud = _cloud_crystals(conn)
    out = []
    for link in rows:
        link = {**link, "src": _to_wire(link.get("src"), ids), "dst": _to_wire(link.get("dst"), ids)}
        try:
            w = uuid.UUID(str(link.get("id")))
        except ValueError:
            out.append(link)
            continue
        held = conn.execute("SELECT l.id, a.crystal FROM link l JOIN atom a ON a.id = l.src_atom "
                            "WHERE l.id = %(w)s OR l.origin = %(w)s ORDER BY l.id", {"w": w}).fetchall()
        mine = [r[0] for r in held if r[1] not in cloud]
        if mine:
            link["id"] = str(mine[0])
        elif held:
            link["id"] = str(uuid7())
        out.append(link)
    return out


def _plan_record(conn, rec: _Rec, vmap: dict[SourceKey, SourceKey], *, origin_base: str, own_base: str,
                 trust: str, person: bool, warnings: list[str], collisions: list[str],
                 ids: dict[str, str] | None = None, crystal=None) -> None:
    """Действие для записи (разд. 4.3, шаг 6): created / unchanged / pending / skipped — тело, статус и пункты.

    Совпадением считается любая локальная ревизия записи (текущая, ждущая, отклонённая, старая), чей content_hash
    или provenance.origin_revision_hash равен хэшу тела подборки или того же тела без полей происхождения (и с
    источниками на локальные объекты): это содержание база уже видела, и повтор подборки ничего не меняет — даже
    если о нём уже решили (отклонили или ушли дальше). origin_revision_hash — хэш тела подборки как есть."""
    t, rev = rec.target, rec.row["revision"]
    raw, incoming_hash = rev["payload"], rev["content_hash"]
    incoming = _map_sources(raw, vmap)
    if rec.legacy:                       # объект подборки amem.bundle/1 — тело в форме атома (objects-as-atoms, 4.2)
        incoming = legacy_entities.as_atom_payload(incoming)
    try:
        keys = {incoming_hash, canon.content_hash(_without_origin(raw)), canon.content_hash(_without_origin(incoming)),
                canon.content_hash(_without_origin(legacy_entities.as_atom_payload(incoming)))}
    except canon.CanonError as e:
        raise BundleError(f"{rec.ref}: the body of the revision does not reduce to the canonical form: {e}") from e
    key = rec.row.get("key")
    local = conn.execute(f"SELECT status, key, crystal FROM {t} WHERE id = %s", (rec.record_id,)).fetchone()
    if local is not None and local[1] and key and local[1] != key:
        collisions.append(f"{rec.ref}: the local key is {local[1]}, in the bundle {key}")
    if key:
        # a key is unique inside one crystal: only a record of the crystal this row is written to owns it (a cloud
        # copy's record with the key is another version, never the owner for a personal import; fixes-storage-2)
        owner = conn.execute(f"SELECT id FROM {t} WHERE key = %s AND crystal = coalesce(%s, %s, "
                             "amemo_main_crystal()) ORDER BY id LIMIT 1",
                             (key, local[2] if local is not None else None, crystal)).fetchone()
        owner = f"{PREFIX[t]}:{owner[0]}" if owner else None
        if owner is not None and owner != rec.ref:
            collisions.append(f"{t} {key}: locally {owner}, in the bundle {rec.ref}")
    # exact strings come back only where their NFC is the body value: the hash checked above still holds
    body = verbatim.apply(dict(incoming), rev.get("verbatim"))
    body = dict(_to_wire(body, ids or {}))         # references by wire id → the local version written here
    if origin_base != own_base:
        body["provenance"] = {**(incoming.get("provenance") or {}), "origin_base": origin_base,
                              "origin_revision_hash": incoming_hash, "origin_agent": _original_author(rec.row)}
        body["provenance"] = {k: v for k, v in body["provenance"].items() if v is not None}
    details = {"origin_base": origin_base, "origin_status": rec.row["status"]}
    if local is None:
        rec.action, rec.body = "created", body
        rec.status, reasons, why = _created_status(rec.row, trust, person)
        rec.reasons = [(w, {**details, "action": "created", **({"why": why} if why else {})}) for w in reasons]
        return
    if local[0] in RETIRED:
        rec.action = "skipped"
        warnings.append(f"{rec.ref}: locally {local[0]} — the bundle does not change it: retiring is decided here")
        return
    if keys & _local_keys(conn, t, rec.record_id):
        rec.action = "unchanged"
        return
    rec.action, rec.body = "pending", body
    rec.reasons = [("imported", {**details, "action": "pending"})]


def _local_keys(conn, target: Target, record_id: uuid.UUID) -> set[str]:
    """Чем база узнаёт уже виденное содержание записи: у каждой её ревизии — content_hash,
    provenance.origin_revision_hash и хэш тела без полей происхождения (сравнение без них — с обеих сторон: обмен
    A → B → A → B без правок не зависит от того, чьи поля происхождения сейчас в теле)."""
    out: set[str] = set()
    for content_hash, origin_hash, payload in conn.execute(
            f"SELECT content_hash, payload->'provenance'->>'origin_revision_hash', "
            f"CASE WHEN payload ? 'provenance' THEN payload END FROM {target}_revision WHERE {target}_id = %s",
            (record_id,)).fetchall():
        out |= {content_hash, *([origin_hash] if origin_hash else [])}
        if payload is not None:
            out.add(canon.content_hash(_without_origin(payload)))
    return out


def _created_status(row: dict, trust: str, person: bool) -> tuple[str, list[str], list[str]]:
    """Статус новой записи, причины пунктов и почему она на проверке (шаг 7).

    trust=review — needs_review и imported. trust=keep — статус подборки, но модель (не person:) не обходит
    политику записей человека и проверки: запись проверенная или решённая в чужой базе (verified, auto_verified,
    rejected, deprecated, superseded), с basis author или написанная человеком (агент ревизии или
    provenance.origin_agent — person:) — needs_review и imported, а не черновик с проверкой смысла моделью.
    Иначе черновик ждёт проверки смысла (semantic), needs_review — пункта imported, как после submit."""
    status, rev = row["status"], row["revision"]
    payload = rev["payload"]
    why = ["trust=review"] if trust == "review" else []
    if not person:
        if status in (*TRUSTED, "rejected", *RETIRED):
            why.append(f"origin_status {status}")
        if payload.get("basis") == "author":
            why.append("basis author")
        for who in dict.fromkeys([rev.get("agent"), (payload.get("provenance") or {}).get("origin_agent")]):
            if isinstance(who, str) and who.startswith("person:"):
                why.append(f"origin_agent {who}")
    if why:
        return "needs_review", ["imported"], why
    if status == "draft":
        return status, ["semantic"], []
    if status == "needs_review":
        return status, ["imported"], []
    return status, [], []


def _link_ends(conn, link: dict) -> tuple[str, uuid.UUID, uuid.UUID, bool]:
    try:
        rel, src, dst = link["rel"], _ref_uuid(link["src"]), _ref_uuid(link["dst"])
        uuid.UUID(link["id"])
    except (KeyError, TypeError, ValueError, AttributeError, IndexError) as e:
        raise BundleError(f"links.jsonl: link {link.get('id')!r} — an incomplete line ({e})") from e
    data = conn.execute("SELECT data FROM concept WHERE scheme = 'rel' AND code = %s", (rel,)).fetchone()
    return rel, src, dst, bool(data and data[0].get("symmetric"))


def _withdrawn(conn, rel: str, src: uuid.UUID, dst: uuid.UUID, symmetric: bool) -> bool:
    """An active owner veto on this relation between these atoms (amemo/link_review.py, table link_veto): an import
    never resurrects a link the owner withdrew."""
    from . import link_review

    return link_review._vetoed(conn, rel, src, dst, symmetric)


def _machine_links(rows: list[dict]) -> dict[str, str | None]:
    """Bundle links not written by a person: link id → source agent (None — not recorded). Whatever review accepted
    them in the source base, its evidence (the runs and their models) does not travel, so here they are written as
    unreviewed machine links (IMPORTED_MACHINE_LINK), never as the importer's own manual links."""
    out = {}
    for link in rows:
        who = link.get("agent")
        if not (isinstance(who, str) and who.startswith("person:")) and isinstance(link.get("id"), str):
            out[link["id"]] = who if isinstance(who, str) else None
    return out


def _parse_time(value, where: str) -> datetime:
    try:
        at = datetime.fromisoformat(value)
    except (TypeError, ValueError) as e:
        raise BundleError(f"{where}: the time {value!r} is not ISO 8601") from e
    if at.tzinfo is None:
        raise BundleError(f"{where}: the time {value!r} has no time zone")
    return at


def _bundle_uuid7(value, where: str) -> uuid.UUID:
    try:
        found = uuid.UUID(value)
    except (TypeError, ValueError, AttributeError) as e:
        raise BundleError(f"{where}: {value!r} is not an id") from e
    if found.version != 7:
        raise BundleError(f"{where}: {value!r} is not a UUIDv7")
    return found


def _ensure_agent(conn, who, where: str) -> str:
    if not (isinstance(who, str) and _AGENT.fullmatch(who)):
        raise BundleError(f"{where}: the agent {who!r} is not person:<name> or model:<name>")
    conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (who,))
    return who


def _write_split(conn, row: dict, changeset: Callable[[], uuid.UUID], warnings: list[str]) -> bool:
    """One split from splits.jsonl. It is bound to the local revision of the parent with the same content_hash, and
    every span must cut the same quote out of that revision's text; otherwise it is skipped with a warning and the
    children keep only derived_from. The stage (applied or undone), the confirming owner, the times and the undo
    report come from the source; the local import changeset stands for both changesets of the source."""
    from . import derived

    where = f"split {row.get('id')!r}"
    op_id = _bundle_uuid7(row.get("id"), where)
    if conn.execute("SELECT 1 FROM derived_op WHERE id = %s", (op_id,)).fetchone():
        return False                                          # imported before: nothing changes
    try:
        parent = _ref_uuid(row["parent"])
        parts = [(int(p["position"]), _ref_uuid(p["ref"]), int(p["start"]), int(p["end"]), p["quote"])
                 for p in row["parts"]]
        state, digest = row["state"], row["digest"]
    except (KeyError, TypeError, ValueError, AttributeError, IndexError) as e:
        raise BundleError(f"{where}: an incomplete line ({e})") from e
    if state not in ("applied", "undone") or not parts:
        raise BundleError(f"{where}: the state {state!r} or the parts are not valid")
    # the same content here: the same hash in this base, or an import of it (provenance.origin_revision_hash)
    local = conn.execute("SELECT n FROM atom_revision WHERE atom_id = %(a)s AND (content_hash = %(h)s "
                         "OR payload->'provenance'->>'origin_revision_hash' = %(h)s) "
                         "ORDER BY content_hash = %(h)s DESC, n LIMIT 1",     # a later local edit may keep provenance
                         {"a": parent, "h": row.get("parent_hash")}).fetchone()
    if local is None:
        warnings.append(f"{where}: atm:{parent} has no revision with the content that was split here — the children "
                        "keep only derived_from")
        return False
    spans = [{"start": start, "end": end, "quote": quote} for _, _, start, end, quote in parts]
    valid = all(isinstance(quote, str) and 0 <= start < end and len(quote) == end - start
                for _, _, start, end, quote in parts)
    if not valid or derived.matching_payload(conn, parent, local[0], spans) is None:
        warnings.append(f"{where}: a span does not cut its quote out of atm:{parent} — skipped")
        return False
    children = [child for _, child, _, _, _ in parts]
    taken = conn.execute("SELECT atom_id FROM derived_part WHERE atom_id = ANY(%s)", (children,)).fetchall()
    known = conn.execute("SELECT count(*) FROM atom WHERE id = ANY(%s)", (children,)).fetchone()[0]
    if taken or known != len(set(children)):
        warnings.append(f"{where}: a child is missing or already belongs to another split here — skipped")
        return False
    if state == "applied" and conn.execute("SELECT 1 FROM derived_op WHERE parent_atom = %s AND parent_revision = %s "
                                           "AND state = 'applied'", (parent, local[0])).fetchone():
        warnings.append(f"{where}: revision {local[0]} of atm:{parent} is already split here — skipped")
        return False
    agent = _ensure_agent(conn, row.get("agent"), where)
    created = _parse_time(row.get("created_at"), where)
    undone = _parse_time(row.get("undone_at"), where) if state == "undone" else None
    report = row.get("undo_report") if state == "undone" else None
    if state == "undone" and not isinstance(report, dict):
        raise BundleError(f"{where}: an undone split without its undo report")
    cs = changeset()
    conn.execute("INSERT INTO derived_op (id, parent_atom, parent_revision, agent, reason, digest, state, "
                 "changeset_id, undo_changeset_id, undo_report, created_at, undone_at) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                 (op_id, parent, local[0], agent, row.get("reason"), digest, state, cs,
                  cs if state == "undone" else None, Jsonb(report) if report is not None else None, created, undone))
    for position, child, start, end, quote in parts:
        conn.execute("INSERT INTO derived_part (op_id, position, atom_id, span_start, span_end, quote) "
                     "VALUES (%s, %s, %s, %s, %s, %s)", (op_id, position, child, start, end, quote))
    return True


def _write_molecule(conn, row: dict, changeset: Callable[[], uuid.UUID], warnings: list[str]) -> bool:
    """One molecule from molecules.jsonl with its id, name, rationale, state, version, creator and event history;
    current members open in the import changeset. A molecule this base already has is left as it is."""
    where = f"molecule {row.get('id')!r}"
    molecule_id = _bundle_uuid7(row.get("id"), where)
    if conn.execute("SELECT 1 FROM molecule WHERE id = %s", (molecule_id,)).fetchone():
        return False
    try:
        members = sorted({_ref_uuid(m) for m in row["members"]})
        name, rationale, state, version = row["name"], row["rationale"], row["state"], int(row["version"])
        history = [(int(e["version"]), e["action"], e["detail"], e["agent"], e["at"]) for e in row["history"]]
    except (KeyError, TypeError, ValueError, AttributeError, IndexError) as e:
        raise BundleError(f"{where}: an incomplete line ({e})") from e
    known = conn.execute("SELECT count(*) FROM atom WHERE id = ANY(%s)", (members,)).fetchone()[0]
    if len(members) < 2 or known != len(members):
        warnings.append(f"{where}: its members are not all here — skipped")
        return False
    agent = _ensure_agent(conn, row.get("agent"), where)
    created = _parse_time(row.get("created_at"), where)
    cs = changeset()
    at = conn.execute("SELECT created_at FROM changeset WHERE id = %s", (cs,)).fetchone()[0]
    conn.execute("INSERT INTO molecule (id, name, rationale, state, version, agent, created_at) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s)", (molecule_id, name, rationale, state, version, agent, created))
    for atom_id in members:
        conn.execute("INSERT INTO molecule_member (molecule_id, atom_id, added_by, added_at) VALUES (%s, %s, %s, %s)",
                     (molecule_id, atom_id, cs, max(at, created)))
    for n, action, detail, who, when in history:
        conn.execute("INSERT INTO molecule_event (id, molecule_id, version, action, detail, agent, changeset_id, at) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                     (uuid7(), molecule_id, n, action, Jsonb(detail), _ensure_agent(conn, who, where), cs,
                      _parse_time(when, where)))
    return True


def _write_derived(conn, split_rows: list[dict], molecule_rows: list[dict], cs: uuid.UUID | None,
                   warnings: list[str], agent: str, reason: str) -> tuple[uuid.UUID | None, dict]:
    """Reuse the records' changeset, or create one when the first derived item is actually written."""
    def changeset() -> uuid.UUID:
        nonlocal cs
        if cs is None:
            cs = records.new_changeset(conn, agent=agent, reason=reason)
        return cs

    counts = {"splits": sum(_write_split(conn, row, changeset, warnings) for row in split_rows),
              "molecules": sum(_write_molecule(conn, row, changeset, warnings) for row in molecule_rows)}
    return cs, counts


def _plan_links(conn, rows: list[dict], warnings: list[str],
                collisions: list[str]) -> tuple[list[dict], list[uuid.UUID]]:
    """Связи (шаг 8): какие создать (тело с id подборки) и какие действующие локальные вывести из оборота.

    Своя связь ищется по id — и тогда обязана совпасть по rel и концам (у симметричной — в любую сторону), иначе
    коллизия bundle_key_collision: id занят другой связью. Выведенная в подборке и действующая локально —
    выводится, только если это та же связь (id, rel, концы): связь с теми же rel и концами под другим id — чужая
    локальная запись, и подборка её не выводит (предупреждение). Новая связь не создаётся, если действующая с теми
    же rel и концами уже есть; выведенная локально остаётся выведенной."""
    create, retire = [], []
    for link in rows:
        rel, src, dst, symmetric = _link_ends(conn, link)
        retired = link.get("retired_at") is not None
        ends = [(src, dst)] + ([(dst, src)] if symmetric else [])
        where = f"link {rel} {link['src']} → {link['dst']}"
        row = conn.execute("SELECT id, retired_at, rel, src_atom, dst_atom FROM link WHERE id = %s",
                           (link["id"],)).fetchone()
        if row is not None and (row[2] != rel or (row[3], row[4]) not in ends):
            collisions.append(f"link {link['id']}: locally {row[2]} {row[3]} → {row[4]}, in the bundle {rel} "
                              f"{src} → {dst}")
            continue
        mine = row[:2] if row is not None else None
        if mine is None:
            same = [r for a, b in ends for r in conn.execute(
                "SELECT id, retired_at FROM link WHERE rel = %s AND src_atom = %s "
                "AND dst_atom = %s ORDER BY retired_at NULLS FIRST", (rel, a, b)).fetchall()]
            active = [r for r in same if r[1] is None]
            other = active[0] if active else same[0] if same else None
            if other is not None and retired and other[1] is None:
                warnings.append(f"{where}: retired in the bundle, but the local link with the same rel and ends has "
                                f"another id ({other[0]}): it is not retired")
                continue
            mine = other
        if mine is None:
            if not retired and _withdrawn(conn, rel, src, dst, symmetric):
                warnings.append(f"{where}: withdrawn locally by the owner — it stays withdrawn until the owner "
                                f"restores it")
            elif not retired:
                create.append({"id": link["id"], **{k: link[k] for k in ("rel", "src", "dst", "note", "qualifiers",
                                                                         "confidence") if link.get(k) is not None}})
        elif retired and mine[1] is None:
            retire.append(mine[0])
        elif not retired and mine[1] is not None:
            warnings.append(f"{where}: retired locally — it stays retired")
    return create, retire


def _level1(conn, recs: list[_Rec], links: list[dict], crystal=None):
    """Уровень 1 над телами, которые будут записаны: новые записи — под @именами (их ещё нет в базе), правки —
    по record_id. Правила о том, кто пишет (basis author, confidence), не применяются: их проверила база-источник,
    автор — в provenance.origin_agent. Ответ — отчёт и @имя → ссылка, чтобы назвать запись в отказе."""
    from .check import Proposal, level1
    from .check.report import Report

    names = {r.ref: f"@b{i}" for i, r in enumerate(recs) if r.action == "created"}
    names |= {f"ent:{ref[4:]}": name for ref, name in names.items()}     # прежний адрес того же атома (bundle/1)
    proposals = []
    for r in recs:
        if r.body is None:
            continue
        payload = _swap(r.body, names)
        if r.action == "created":
            proposals.append(Proposal(r.target, {**payload, "ref": names[r.ref]}))
        else:
            proposals.append(Proposal(r.target, payload, record_id=r.record_id))
    report = Report()
    # связи merged_into подборки — следы объединений базы-источника: переносятся как есть (M5 рецензии)
    level1.check(conn, proposals, [_swap({k: v for k, v in l.items() if k != "id"}, names) for l in links], report,
                 redirects=True, crystal=crystal)
    return report, {v: k for k, v in names.items() if k.startswith("atm:")}


def _report_json(report, names: dict[str, str]) -> dict:
    """Отчёт amem.check/1 уровня 1 с местами по ссылкам записей подборки вместо временных @имён."""
    body = report.as_json(levels={"1": "done"}, records=[], templates=[], degraded=[])
    for issue in body["issues"]:
        issue["where"] = _NAME.sub(lambda m: names.get(m[0], m[0]), issue["where"])
    return body


def _history_rows(conn, recs: list[_Rec], origin_base: str) -> list[tuple]:
    """Ревизии подборки с историей — для import_history: история и текущая, каких там ещё нет (хэши сверены)."""
    out = []
    for r in recs:
        have = {n: (checksum, original, snapshot) for n, checksum, original, snapshot in conn.execute(
            "SELECT n,content_hash,origin_revision::text,ontology_digest FROM import_history "
            "WHERE origin_base=%s AND record_id=%s", (origin_base, r.record_id))}
        for h in [*(r.row.get("history") or []), r.row["revision"]]:
            identity = (h["content_hash"], h.get("id"), h.get("ontology"))
            previous = have.get(h.get("n"))
            if previous:
                if previous[0] != identity[0] or (previous[1] and previous != identity):
                    raise BundleError("conflicting original revision in import history", code=DAMAGED)
                continue
            try:
                person = _person_ref(h.get("person"), r.ref)
                out.append((r.target, r.record_id, int(h["n"]), h["content_hash"], h["payload"], h["recorded_at"],
                            h.get("agent"), person["uid"] if person else None, h.get("id"), h.get("ontology"),
                            h.get("credit")))
            except (KeyError, TypeError, ValueError) as e:
                raise BundleError(f"{r.ref}: a revision of the history — an incomplete line ({e})") from e
            have[h["n"]] = identity
    return out


def _own_check(conn, store, rec: _Rec, crystal=None) -> None:
    """Своя сверка источников тела, которое будет записано (шаг 9), — не верой подборке: файл с копией версии в
    хранилище или на месте сверяется уровнем 2 (level2.judge_source: место и цитата по тексту файла или хранимому
    тексту); ни файла, ни текста — no_file, пока файл не придёт; страница сайта и переписка — external. Итоги sources.jsonl не переносятся: чужой вердикт —
    утверждение, которое здесь не проверено. Считается до транзакции записи и без блокировки объектов (извлечение
    текста бывает долгим) — по копиям, уже принятым adopt; итоги — в rec.checks и rec.unconfirmed."""
    from .check import level2
    from .check.report import Report

    from . import profile

    t = rec.target
    rec.checks, rec.unconfirmed, rec.witnessed = [], [], set()
    from . import witness
    kind = rec.body.get("kind") or rec.body.get("entity_class")
    rules = profile.rules_for_kind(conn, kind, crystal=crystal) if kind else None       # вид-объект сверяется мягко (шаблон object)
    for position, src in enumerate(rec.body.get("sources") or []):
        try:
            object_id, n = _ref_uuid(src["object"]), src["object_version"]
            kind = conn.execute("SELECT kind FROM object WHERE id = %s", (object_id,)).fetchone()[0]
        except (KeyError, TypeError, ValueError, AttributeError, IndexError):
            continue                # источник без объекта или с чужим объектом: тело отвергнет records.commit
        if not isinstance(n, int):
            continue
        # ни копии, ни файла на месте, ни хранимого текста — judge_source сам даёт no_file; прочитанный раньше текст
        # сверяет цитату и без файла (lit-1)
        got = level2.judge_source(conn, store, t, src, position, Report(), rules=rules)
        verdict, page, anchor = got.verdict, got.page, got.anchor
        if verdict is None:
            continue                                      # не сверялся (источник сущности-документа, правило PDF)
        rec.checks.append((position, verdict, page, anchor))
        # a file not here whose quote a witness of the shown revision found: not unconfirmed, no warning (lit-30b)
        if verdict == "no_file" and witness.covers(conn, src, position, (rec.row.get("revision") or {}).get(
                "witnesses"), rec.body):
            rec.witnessed.add(position)
            continue
        if level2.strict(rules) and verdict in UNCONFIRMED:
            rec.unconfirmed.append({"position": position, "object": src["object"], "object_version": n,
                                    "verdict": verdict})


def _apply_checks(conn, rec: _Rec, at: datetime, warnings: list[str]) -> None:
    """Итоги своей сверки (_own_check) — в строки source созданной ревизии, в транзакции записи."""
    t = rec.target
    for position, verdict, page, anchor in rec.checks:
        if (verdict in SHAKY or verdict == "no_file") and position not in rec.witnessed:
            warnings.append(f"{rec.ref}: sources[{position}]: own check against the file — {verdict}")
        conn.execute(f"UPDATE source SET verdict = %s, page = %s, anchor = %s, checked_at = %s "
                     f"WHERE {t}_revision_id = %s AND position = %s",
                     (verdict, page, anchor, at, rec.revision.revision_id, position))


def _unconfirmed(conn, rec: _Rec, verdicts: list[dict], *, agent: str, origin_base: str,
                 at: datetime) -> list[tuple[str, dict]]:
    """Атом, чьё место своя сверка не подтвердила (fuzzy, not_found, no_file), не остаётся проверенным или
    черновиком на проверку смысла: проверять смысл без подтверждённого места нельзя, а чужой проверке здесь
    подтверждения нет. Новая запись — needs_review с пунктом imported и итогами в details; у ждущей ревизии
    (pending) статус не трогается — итоги идут в details её пункта imported. Запись, выведенная из оборота или
    отвергнутая в базе-источнике, остаётся такой: вопроса к ней нет."""
    if rec.action == "created" and rec.status not in ("verified", "auto_verified", "draft", "needs_review"):
        return list(rec.reasons)
    if rec.action == "created" and rec.status != "needs_review":
        records.set_status_locked(conn, rec.target, rec.record_id, "needs_review", agent=agent,
                                  reason="import: своя сверка не подтвердила источник", at=at)
    details = {"origin_base": origin_base, "origin_status": rec.row["status"], "action": rec.action,
               "verdicts": verdicts}
    return [("imported", details), *((why, d) for why, d in rec.reasons if why not in ("imported", "semantic"))]


def _concept_problem(concept: dict) -> str | None:
    """Понятие величины из подборки — по схеме Concept и с единицей UCUM; ответ — что не так, или None."""
    from .check import units

    try:
        model_v1.Concept.model_validate_json(json.dumps(concept, ensure_ascii=False), strict=True)
    except ValidationError as e:
        return f"does not match the Concept schema ({e.error_count()} errors: {e.errors()[0]['msg']})"
    unit = concept.get("unit")
    if unit is not None and not units.is_ucum(unit):
        return f"the unit {unit!r} is not a UCUM code"
    return None


def _stale_sources(conn, rec: _Rec, texts: dict) -> dict | None:
    """Источники созданной ревизии на не последнюю локальную версию объекта — details пункта source_changed, как у
    записанной здесь (review._stale_sources). texts — прочитанные тексты новейших версий, одно чтение на подборку."""
    rows = review._stale_sources(conn, rec.target, rec.revision.revision_id, texts)
    return review.source_changed_details(rows) if rows else None


def import_(conn: psycopg.Connection, store, folder: Path, *, agent: str, trust: str = "keep",
            dry_run: bool = False, tmp_dir: Path | None = None, crystal=None, name: str | None = None) -> Imported:
    """Влить подборку (папку или zip): id сохраняются, ничего не затирается (спецификация 3c, разд. 4.3). name — имя
    файла, который загрузил человек: его называет вопрос «Нового» об этом импорте (activity: в обмен не уходит).

    Порядок: манифест и sha256 частей → пакеты (bundle_pack_missing) → строки и хэши тел (и истории) → объекты
    (сопоставление с локальными, bundle_object_conflict) и план записей и связей, коллизии ключей и id связей
    (bundle_key_collision) → уровень 1 → объекты с новыми версиями, путями или файлами — каждый своей транзакцией
    objects.adopt (строки и копии файлов) → своя сверка источников по принятым копиям → одна транзакция записи:
    агент, разделяемая блокировка объектов, отметки объектов, понятия агентов (величины), записи и связи одним
    records.commit (keep_ids), итоги сверки, статусы и пункты очереди, вывод связей из оборота, import_history.
    Соединение — с autocommit=True (db.connect), иначе BundleError до любого чтения: приём объектов и запись идут
    своими транзакциями. Отказ до приёма объектов — BundleError (code и details), и в базе ничего не появилось.
    Отказ при приёме объекта (ObjectError, StoreError), в своей сверке (ObjectError, StoreError — например, копии
    версии нет в хранилище) или в транзакции записи — тоже BundleError: записей, связей и пакета изменений нет,
    а принятое до отказа своими транзакциями остаётся, как после ingest: объекты с копиями (копия файла —
    содержимое, а не утверждение), пункты source_changed, которые adopt поставил для новой версии известного
    объекта, кэш текста (object_text) и строка агента. Повторный импорт примет объекты как есть (adopt идемпотентен)
    и запишет остальное. Коды отказа: bundle_damaged (DAMAGED), bundle_pack_missing, bundle_pack_conflict
    (PACK_CONFLICT), bundle_object_conflict, bundle_key_collision, bundle_level1 (LEVEL1); ошибка самих данных строки
    (не JSON, неверный хэш тела) — без кода.

    Свои виды (пакет mine, подпроект 4, разд. 6a.3): с папкой packs/mine/ виды, которых в базе нет, добавляются в
    mine той же транзакцией записи, раньше записей (вливает только человек — иначе MineError(forbidden));
    уровень 1 видит их в пробной транзакции с откатом. Тот же код с другим содержимым или код пакета из файла —
    коллизия в collisions (у dry_run) или отказ bundle_pack_conflict; dry_run показывает добавляемые виды в kinds.
    Свой кристалл долго занят записью — MineError(ontology_changed), и у dry_run тоже: повторить.

    Блокировка — как у submit и ingest (разд. 7.5 спецификации 3): исключительная блокировка объектов
    (OBJECTS_LOCK) берётся только на время приёма одного объекта — его строк и копий, как у objects.ingest; своя
    сверка (извлечение текста бывает долгим) идёт без неё. Транзакция записи держит разделяемую: submit её не ждёт,
    а ingest, adopt и backup.snapshot ждут только фиксации записи. Новая версия объекта, принятая параллельным
    ingest между приёмом объектов и записью, даёт ревизии со ссылкой на прежнюю версию пункт source_changed: под
    разделяемой блокировкой видна последняя версия. Импорт без нового в объектах (повтор той же подборки)
    исключительную блокировку не берёт — кроме объекта, у которого adopt пропустил копию (в хранилище нет копии
    предыдущей версии): он не известен целиком (_known) и принимается при каждом повторе, пока копии не придут.

    trust=keep — статус записи из подборки; модель (не person:) не сохраняет проверенное и решённое в чужой базе,
    basis author и записи человека — они needs_review с пунктом imported. review — все новые записи needs_review
    с пунктом imported. Расхождение с локальной записью — ревизия pending с пунктом imported, текущая не
    меняется. dry_run — план без записи: счётчики, предупреждения, коллизии (вместо отказа) и отчёт уровня 1.
    zip распаковывается во временную папку в tmp_dir (opened).

    crystal — кристалл новых записей (amemo.crystals); None — основной. Кристалл в подборку не входит, а запись,
    которая уже есть в базе, остаётся в своём кристалле (как с папкой). Нет такого кристалла или он влит —
    CrystalError до любого чтения подборки."""
    if not conn.autocommit:
        raise BundleError("import_: a connection with autocommit=True is required (db.connect): otherwise taking objects in and the write "
                          "are not committed")
    if trust not in TRUST:
        raise BundleError(f"trust: {trust!r} — keep or review is expected")
    if crystal is not None:
        crystal = crystals.as_id(crystal)
        crystals.require_active(conn, crystal)
    folder = Path(folder)
    with opened(folder, tmp_dir=tmp_dir) as root:
        manifest = _manifest(root, folder)
        damaged = _damaged(root, manifest)
        if damaged:
            raise BundleError(f"{folder.name}: parts of the bundle are damaged: {', '.join(damaged)}", code=DAMAGED,
                              damaged=damaged)
        from . import db
        from .ontology import portable, registry
        try:
            schema = portable.read(root, manifest["parts"])
        except (ValueError, KeyError, TypeError) as exc:
            raise BundleError("the bundle ontology is invalid", code=DAMAGED) from exc
        if schema and not _schema_holds(conn, crystal, schema):
            raise BundleError("preview and confirm the bundled crystal.lock in the target crystal before importing",
                              code="bundle_ontology_mismatch")
        installed: list[str] = []
        try:
            kinds = _check_packs(conn, manifest, root, folder)
        except BundleError as e:
            # пакетов видов нет, но они лежат в подборке: человек ставит их сам, без AMEMO_PACKS и prepare
            if e.code != "bundle_pack_missing" or not agent.startswith("person:"):
                raise
            installed = install_packs(conn, manifest, root, folder)
            if not installed:
                raise
            kinds = _check_packs(conn, manifest, root, folder)
        own = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
        if own is None:
            raise BundleError("the base has no base_id — run prepare")
        own_base, origin_base = own[0], manifest["base_id"]
        legacy = [_v1_entity_row(row) for row in _read_jsonl(root, "entities.jsonl")] \
            if manifest["format"] == "amem.bundle/1" else []
        recs = [_Rec("atom", row, _check_row("atom", row, "entities.jsonl"), legacy=True) for row in legacy]
        recs += [_Rec("atom", row, _check_row("atom", row, "atoms.jsonl")) for row in _read_jsonl(root, "atoms.jsonl")]
        for rec in recs:
            for rev in [rec.row["revision"], *rec.row.get("history", [])]:
                if rev.get("ontology") is not None and (not schema or rev["ontology"] not in schema[1]):
                    raise BundleError("revision requires an unknown schema snapshot", code=DAMAGED)
        link_rows, object_rows = _read_jsonl(root, "links.jsonl"), _read_jsonl(root, "objects.jsonl")
        wire_ids = {r.record_id for r in recs}
        local_ids = _local_ids(conn, recs, crystal)
        if schema:
            ids = wire_ids
            if (any(_body_refs(rev["payload"]) - ids for rec in recs
                    for rev in [rec.row["revision"], *rec.row.get("history", [])])
                    or any(_ref_uuid(link[k]) not in ids for link in link_rows for k in ("src", "dst"))
                    or conn.execute("SELECT 1 FROM atom WHERE id=ANY(%s::uuid[]) AND "
                                    "crystal<>coalesce(%s,amemo_main_crystal()) LIMIT 1",
                                    ([r.record_id for r in recs], crystal)).fetchone()):
                raise BundleError("full copy is not closed within the target crystal", code=DAMAGED)
        concepts = _read_jsonl(root, "concepts.jsonl")
        files = {f"sha256:{PurePosixPath(n).name}": root / n for n in manifest["parts"]
                 if n.startswith("objects/sha256/")}
        warnings: list[str] = [f"packs of kinds from the bundle are installed: {', '.join(installed)}"] if installed else []
        new_kinds, pack_collisions = mine.compare(conn, kinds, crystal=crystal) if kinds else ([], [])
        kinds = [k for k in kinds if k[0].code in new_kinds]
        collisions: list[str] = list(pack_collisions)
        adopt, vmap, new_objects, keep = _plan_objects(conn, store, object_rows, _referenced(recs), files, warnings)
        person = agent.startswith("person:")
        for rec in recs:
            _plan_record(conn, rec, vmap, origin_base=origin_base, own_base=own_base, trust=trust, person=person,
                         warnings=warnings, collisions=collisions, ids=local_ids, crystal=crystal)
        link_rows = _local_links(conn, link_rows, local_ids)
        new_links, retire = _plan_links(conn, link_rows, warnings, collisions)
        machine = _machine_links(link_rows)
        split_rows = _optional_jsonl(root, manifest, "splits.jsonl")
        key_rows = _optional_jsonl(root, manifest, KEYS_PART)
        molecule_rows = _optional_jsonl(root, manifest, "molecules.jsonl")
        counts = {a: sum(r.action == a for r in recs) for a in ("created", "unchanged", "pending", "skipped")}
        counts |= {"links": len(new_links), "objects": new_objects}
        if kinds or pack_collisions:
            counts["kinds"] = len(new_kinds)
        try:
            report, names = _level1_with_kinds(conn, recs, new_links, kinds, agent=agent, crystal=crystal)
        except BundleError as e:
            if not dry_run or e.code != PACK_CONFLICT:
                raise
            # пробный импорт: вид, который не проходит проверку пакета, — коллизия отчёта, а не отказ
            collisions.extend(e.details.get("collisions") or [str(e)])
            report, names = _level1(conn, recs, new_links, crystal)
        if dry_run:
            return Imported(None, counts, warnings=warnings, collisions=collisions, report=_report_json(report, names),
                            complete=not collisions and not report.has_violations(), kinds=new_kinds)
        if pack_collisions:
            raise BundleError("own kinds of the bundle differ from the crystal: " + "; ".join(pack_collisions),
                              code=PACK_CONFLICT, collisions=pack_collisions)
        if kinds and not person:
            raise mine.MineError(f"only a person (person:) adds own kinds from a bundle ({', '.join(new_kinds)}), "
                                 f"not {agent}", code="forbidden")
        if collisions:
            raise BundleError("collisions of keys and link ids: " + "; ".join(collisions), code="bundle_key_collision",
                              collisions=collisions)
        if report.has_violations():
            text = _NAME.sub(lambda m: names.get(m[0], m[0]), report.summary())
            raise BundleError("the bundle did not pass level 1:\n" + text, code=LEVEL1,
                              report=_report_json(report, names))
        # история — только у подборки with_history и только чужая: своя история и так в базе
        history = (_history_rows(conn, recs, origin_base) if manifest["with_history"] and origin_base != own_base
                   else [])
        # объекты — каждый своей транзакцией, до записи (как resolve_sources у submit): копия файла — содержимое,
        # а не утверждение, и исключительная блокировка объектов держится только на время одного объекта
        for record in adopt:
            try:
                warnings.extend(objects.adopt(conn, store, record, files=files, agent=agent))
            except (objects.ObjectError, StoreError) as e:
                raise BundleError(f"the bundle is not accepted: {e}") from e
        # a version known here under another object, whose file is gone: the bytes that came are kept
        from . import moved
        for oid, m, digest, name in keep:
            try:
                with conn.transaction():
                    at = objects._lock(conn)
                    objects.init_store(conn, store)
                    objects.keep_bytes(conn, store, oid, m, files[digest], name, digest, agent=agent, at=at,
                                       origin="bundle")
            except (objects.ObjectError, StoreError) as e:
                raise BundleError(f"the bundle is not accepted: {e}") from e
            moved.arrived(conn, store, digest)
        for rec in recs:
            if rec.body is None:
                continue
            try:
                _own_check(conn, store, rec, crystal)
            except (objects.ObjectError, StoreError) as e:
                raise BundleError(f"the bundle is not written: {rec.ref}: own check of the sources is not done ({e}); "
                                  "the objects taken in stay") from e
        try:
            with conn.transaction():
                if kinds:       # before the schema below: a save of a kind takes the two locks in this order
                    conn.execute("SELECT pg_advisory_xact_lock(%s)", (db.MINE_LOCK,))
                if schema:
                    if not _schema_holds(conn, crystal, schema, locked=True):
                        raise BundleError("target ontology changed during import", code="bundle_ontology_mismatch")
                    for pin, raw in schema[1].values():
                        registry.store(conn, pin, raw)
                if kinds:                                    # свои виды — до записей: записи их видов проверяются
                    _adopt_kinds(conn, kinds, agent=agent, crystal=crystal)
                reason = f"import {origin_base} {manifest['created_at']}"
                cs, queued = _write(conn, recs, new_links, retire, object_rows, concepts, history, vmap, warnings,
                                    agent=agent, origin_base=origin_base, reason=reason, machine=machine, name=name,
                                    crystal=crystal, confirmed_credit=agent.startswith("person:") and trust == "keep")
                _pair_imported(conn, recs)
                _take_signatures(conn, recs, key_rows, crystal)
                _take_witnesses(conn, recs)
                if split_rows or molecule_rows:
                    cs, derived_counts = _write_derived(conn, split_rows, molecule_rows, cs, warnings, agent, reason)
                    counts.update(derived_counts)
        except objects.ObjectError as e:                     # отметка объекта (objects.mark)
            raise BundleError(f"the bundle is not accepted: {e}") from e
        except RecordError as e:
            # ключ, занятый между планом и записью (records ловит UniqueViolation ключа и называет его)
            taken = isinstance(e.__cause__, psycopg.errors.UniqueViolation)
            raise BundleError(f"the bundle is not written: {e}", code="bundle_key_collision" if taken else None) from e
        except psycopg.errors.IntegrityError as e:            # ограничение таблицы, которое план не предвидел
            taken = isinstance(e, psycopg.errors.UniqueViolation)
            raise BundleError(f"the bundle is not written: {e.diag.message_primary}",
                              code="bundle_key_collision" if taken else None) from e
    _place(conn, recs, agent, warnings)
    legacy_entities.upgrade(conn)        # тела amem.entity/1, если какие-то стали текущими, — в форме атома
    return Imported(cs, counts, queued=queued, warnings=warnings, report=_report_json(report, names),
                    complete=not queued, kinds=new_kinds)


def _parents(rec: _Rec) -> list[uuid.UUID] | None:
    """The original revision of the bundle (its id in the source base): the imported revision keeps it as parents,
    so that a common past of two versions is provable later."""
    try:
        return [uuid.UUID(str(rec.row["revision"]["id"]))]
    except (KeyError, TypeError, ValueError):
        return None


def _take_signatures(conn, recs: list[_Rec], key_rows: list[dict], crystal) -> None:
    """net-11, part 8: keys.jsonl first (each statement checked here), then the signatures of each shown revision that
    was written or matched; a signature is kept only when it fits the written body here (text_signatures.take_bundled)."""
    signed = [r for r in recs if r.revision is not None and r.row["revision"].get("signatures")]
    if not signed:
        return
    from . import person_keys, text_signatures
    proved = person_keys.take_bundle_keys(conn, key_rows, crystal or crystals.main_id(conn))
    for r in signed:
        rev = r.row["revision"]
        author = (rev.get("person") or {}).get("uid") if isinstance(rev.get("person"), dict) else None
        text_signatures.take_bundled(conn, r.revision.revision_id, rev["signatures"], record=str(r.row["id"]),
                                     author=author, proved=proved)


def _take_witnesses(conn, recs: list[_Rec]) -> None:
    """lit-30b: the witnesses of each shown revision that was written, under its id here; each is placed by its quote
    and file (witness.take_doc): a signature that does not fit is not kept."""
    from . import witness
    for r in recs:
        items = (r.row.get("revision") or {}).get("witnesses")
        if r.revision is None or r.action != "created" or not items:
            continue
        witness.take_doc(conn, r.revision.revision_id, r.revision.revision_id, items)


def _pair_imported(conn, recs: list[_Rec]) -> None:
    """A personal record created because only a cloud copy had the record: origin = the wire id, and a pair with the
    cloud row (found import). The cloud row itself is not touched."""
    for rec in recs:
        if rec.origin is None or rec.action != "created" or rec.revision is None:
            continue
        conn.execute("UPDATE atom SET origin = %s WHERE id = %s AND origin IS NULL", (rec.origin, rec.record_id))
        for cloud, home in rec.cloud or []:
            conn.execute("INSERT INTO version_pair (id, mine, crystal, wire, cloud, found) VALUES (%s, %s, %s, %s, "
                         "%s, 'import') ON CONFLICT (mine, crystal) DO NOTHING",
                         (uuid7(), rec.record_id, home, rec.origin, cloud))


def _place(conn, recs: list[_Rec], agent: str, warnings: list[str]) -> None:
    """Новые записи — в папки, где они лежали в базе-источнике (поле folder строки подборки); уже бывшие записи
    остаются, где их держит получатель. Неверный путь — предупреждение, запись — без папки."""
    from . import folders

    for rec in recs:
        path = rec.row.get("folder")
        if rec.action != "created" or not isinstance(path, str) or not path.strip():
            continue
        try:
            folders.move(conn, rec.ref, path, agent=agent)
        except (folders.FolderError, RecordError) as e:
            warnings.append(f"{rec.ref}: the folder {path!r} is not set: {e}")


class _Trial(Exception):
    """Откат пробной транзакции: свои виды подборки видны только уровню 1."""


def _schema_holds(conn, crystal, schema, *, locked: bool = False) -> bool:
    """The target crystal has every definition of the copy (portable.read) with the same rules. The bytes of the schema
    decide, not its lock: a built-in lock of an earlier release reads back as local."""
    from .ontology import registry
    from .ontology.lock import ARTIFACT_LIMIT, decode
    was, now = schema[0]["ontology"]["sha256"], registry.state(conn, crystal, locked=locked)["digest"]
    return now == was or registry.covers(registry.document(conn, now), decode(schema[1][was][1], ARTIFACT_LIMIT))


def _adopt_kinds(conn, kinds: list[tuple], *, agent: str, crystal, dry_run: bool = False) -> None:
    """Свои виды подборки — в mine (mine.adopt); вид, который не встаёт в эту базу, — bundle_pack_conflict. Кристалл
    занят записью (ontology_changed) — не расхождение видов: отказ проходит как есть, импорт повторяют."""
    try:
        mine.adopt(conn, kinds, agent=agent, dry_run=dry_run, crystal=crystal)
    except mine.MineError as e:
        if e.code in ("forbidden", "ontology_changed"):
            raise
        raise BundleError(f"own kinds of the bundle do not go into the crystal: {e}", code=PACK_CONFLICT,
                          collisions=[str(e)]) from e


def _level1_with_kinds(conn, recs: list[_Rec], links: list[dict], kinds: list[tuple], *, agent: str, crystal=None):
    """Уровень 1 так, как будто новые свои виды подборки уже в mine: виды добавляются в транзакции, которую
    уровень 1 откатывает, — до записи (и у dry_run) в базе их нет."""
    if not kinds:
        return _level1(conn, recs, links, crystal)
    out = None
    try:
        with conn.transaction():
            _adopt_kinds(conn, kinds, agent=agent, crystal=crystal, dry_run=True)
            out = _level1(conn, recs, links, crystal)
            raise _Trial
    except _Trial:
        pass
    return out


def _write(conn, recs: list[_Rec], new_links: list[dict], retire: list[uuid.UUID], object_rows: list[dict],
           concepts: list[dict], history: list[tuple], vmap: dict[SourceKey, SourceKey], warnings: list[str], *,
           agent: str, origin_base: str, reason: str,
           machine: dict[str, str | None] | None = None, crystal=None, confirmed_credit=False,
           name: str | None = None) -> tuple[uuid.UUID | None, list[dict]]:
    """Запись импорта в уже открытой транзакции (функции записи ниже становятся точками сохранения). Порядок
    блокировок — как у submit (разд. 7.5 спецификации 3, шаги 1–2): агент, разделяемая блокировка объектов, записи."""
    conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
    identity.for_changeset(conn, agent)              # человек пакета импорта — тоже до блокировок
    identity.register(conn, [p for r in recs for p in _people(r.row)])     # люди подборки — по uid, без агента
    # новая версия объекта, принятая параллельным ingest после приёма объектов подборки, не теряет source_changed:
    # под этой блокировкой _stale_sources видит последнюю версию, и новой до фиксации не появится
    conn.execute("SELECT pg_advisory_xact_lock_shared(%s)", (objects.OBJECTS_LOCK,))
    mapped = {ref for ref, _ in vmap}
    for o in object_rows:
        mark = o.get("status")
        if not isinstance(mark, dict) or f"obj:{o.get('id')}" in mapped:
            continue
        local = lookup.object_status(conn, o["id"])
        if local is None:
            # отметку ставит тот, кто вливает: чужой агент в журнале этой базы не действовал; кто и когда — в note
            origin = f"из подборки: {mark.get('agent') or '?'}, {mark.get('changed_at') or '?'}"
            note = f"{mark['note']} ({origin})" if mark.get("note") else origin
            objects.mark(conn, o["id"], mark.get("status"), agent=agent, note=note)
        elif local["status"] != mark.get("status"):
            warnings.append(f"obj:{o['id']}: the mark {local['status']} is local, in the bundle {mark.get('status')} — "
                            "the local one stays")
    for c in concepts:
        scheme, code = c.get("scheme"), c.get("code")
        if not isinstance(scheme, str) or not isinstance(code, str):
            continue
        if scheme not in CONCEPT_SCHEMES:
            # виды, классы, связи — словари пакетов: подборка их не ставит, иначе обошла бы проверку пакетов
            warnings.append(f"concept {scheme}.{code}: the scheme {scheme} is not accepted from a bundle — skipped")
            continue
        problem = _concept_problem(c)
        if problem:
            warnings.append(f"concept {scheme}.{code}: {problem} — skipped")
            continue
        row = conn.execute("SELECT data FROM concept WHERE scheme = %s AND code = %s", (scheme, code)).fetchone()
        if row is None:
            conn.execute("INSERT INTO concept (scheme, code, data, origin, updated_at) VALUES (%s, %s, %s, 'agent', "
                         "now())", (scheme, code, Jsonb(c)))
        elif row[0] != c:
            warnings.append(f"concept {scheme}.{code} differs from the local one — the local one stays")
    writing = [r for r in recs if r.body is not None]
    items = [records.Item(r.target, r.body, record_id=r.record_id, status=r.status if r.action == "created" else None,
                          review_state="none" if r.action == "created" else "pending", parents=_parents(r))
             for r in writing]
    cs: uuid.UUID | None = None
    queued: list[dict] = []
    machine = machine or {}
    machine_links = [link for link in new_links if link["id"] in machine]
    new_links = [link for link in new_links if link["id"] not in machine]
    if items or new_links:
        created = [r for r in writing if r.action == "created"]
        authors = {f"{PREFIX[r.target]}:{r.record_id}": _original_author(r.row) for r in created}
        persons = {f"{PREFIX[r.target]}:{r.record_id}":
                   (_person_ref(r.row.get("author_person"), r.ref) or {}).get("uid") for r in created}
        activity = uuid7() if name else None
        if activity:
            conn.execute("INSERT INTO activity (id, kind, label, started_at) VALUES (%s, 'task', %s, now())",
                         (activity, name))
        done = records.commit(conn, items, new_links, agent=agent, activity=activity, reason=reason, keep_ids=True,
                              check_report=authorship.import_report(origin_base, authors, persons), crystal=crystal)
        cs = done.changeset_id
        for r, rev in zip(writing, done.revisions):
            r.revision = rev
            foreign = r.row["revision"]
            if rev.created:
                if confirmed_credit and "credit" in foreign:
                    credits.save(conn, rev.revision_id, foreign["credit"])
                elif foreign.get("n") != 1 or rev.n != 1:
                    credits.save(conn, rev.revision_id, {"writer": None})
    elif history:
        # записи и связи совпали, а истории ещё нет: строки import_history тоже ссылаются на пакет изменений
        cs = records.new_changeset(conn, agent=agent, reason=reason)
    at = conn.execute("SELECT created_at FROM changeset WHERE id = %s", (cs,)).fetchone()[0] if cs else None
    texts: dict = {}
    for r in writing:
        if not r.revision.created:
            continue
        _apply_checks(conn, r, at, warnings)
        reasons = (_unconfirmed(conn, r, r.unconfirmed, agent=agent, origin_base=origin_base, at=at)
                   if r.unconfirmed else list(r.reasons))
        stale = _stale_sources(conn, r, texts)
        if stale:
            reasons.append(("source_changed", stale))
        for why, details in reasons:
            item = review.insert_item(conn, r.target, r.record_id, r.revision.revision_id, why, changeset_id=cs,
                                      details=details, agent=agent, at=at)
            if item is not None:
                queued.append({**item, "ref": r.ref})
    if machine_links:
        report = {**authorship.import_report(origin_base, {}),
                  "link_agents": {link["id"]: machine[link["id"]] for link in machine_links}}
        written = records.commit(conn, [], machine_links, agent=IMPORTED_MACHINE_LINK, keep_ids=True,
                                 reason=f"{reason}: machine links, not reviewed in this crystal", check_report=report)
        cs = cs or written.changeset_id
    for link_id in retire:
        records.retire_link(conn, link_id, agent=agent, reason="импорт: связь выведена из оборота в кристалле-источнике")
    for target, record_id, n, content_hash, payload, recorded_at, by, person, original, pin, credit in history:
        conn.execute("INSERT INTO import_history (id, changeset_id, target, record_id, origin_base, n, content_hash, "
                     "payload,recorded_at,agent,person,origin_revision,ontology_digest,origin_credit) "
                     "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) "
                     "ON CONFLICT (origin_base, record_id, n) DO NOTHING",
                     (uuid7(), cs, target, record_id, origin_base, n, content_hash, Jsonb(payload),
                      recorded_at, by, person, original, pin, Jsonb(credit) if credit else None))
    return cs, queued
