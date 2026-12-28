"""Какие кристаллы видит облачный чат (план 2026-12-15-amemo-cloud-access, разд. 8; ревью P1-1).

Выданный доступ называет свои кристаллы (права в каждом — amemo/rights.py). Слой библиотеки фильтра по кристаллам не
знает, поэтому облачный вызов инструмента MCP проходит здесь с двух сторон:

- check_inputs — до инструмента: кристалл в аргументах (crystal) только из выданных; ссылка на запись (atm:/ent:,
  UUID или ключ) — только на запись выданного кристалла и не скрытую (visibility: private); у amemo_submit назначение новой
  записи проверяет маршрутизатор до записи;
- clean — после инструмента: из ответа снизу вверх убирается каждый элемент списка (и ключ словаря), который
  называет запись или кристалл вне выдачи или скрытую запись. Если после этого такое имя ещё осталось где-то в
  ответе (не в элементе списка), ответ не отдаётся целиком: OutsideGrant. Это и есть запрет по умолчанию: ответ,
  который нельзя отфильтровать, не уходит.

Записью считается всё, что называет atm:/ent:<UUID> или голый UUID строки atom; кристаллом — UUID строки crystal.
Ссылка atm:/ent: на UUID, которого нет в atom, тоже считается чужой (скрыть лучше, чем выдать). Прочие UUID
(ревизии, выдачи, пакеты) не трогаются.
"""
from __future__ import annotations

import re
import uuid
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass

import psycopg

from . import textform, visibility
UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_UUID = re.compile(UUID, re.IGNORECASE)
_REF_UUID = re.compile(rf"\b(?:atm|ent):({UUID})", re.IGNORECASE)


class OutsideGrant(PermissionError):
    """Запрос или ответ касается кристалла или записи вне выданного доступа."""


@dataclass(frozen=True)
class Scope:
    crystals: frozenset[uuid.UUID]


def _strings(value) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, item in value.items():
            if isinstance(key, str):
                yield key
            yield from _strings(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _strings(item)


def _ids(value) -> set[str]:
    return {m.group(0).lower() for text in _strings(value) for m in _UUID.finditer(text)}


def mentions(text: str) -> bool:
    """Есть ли в тексте хоть один UUID: без них clean нечего искать, и база ему не нужна."""
    return _UUID.search(text) is not None


def _ref_ids(value) -> set[str]:
    return {m.group(1).lower() for text in _strings(value) for m in _REF_UUID.finditer(text)}


def outside(conn: psycopg.Connection, scope: Scope, ids: Iterable[str], refs: Iterable[str] = ()) -> set[str]:
    """UUID из ids, которые называют чужое: запись чужого кристалла или скрытую, кристалл вне выдачи, ссылку
    atm:/ent: на несуществующую запись."""
    ids, refs = set(ids), set(refs)
    if not ids and not refs:
        return set()
    wanted = list(ids | refs)
    atoms = conn.execute(
        "SELECT a.id::text, a.crystal, coalesce(c.payload #>> '{scope,visibility}', '') = 'private' "
        f"OR NOT {visibility.sql('a')} "
        "FROM atom a LEFT JOIN atom_current c ON c.atom_id = a.id WHERE a.id = ANY(%s::uuid[])", (wanted,)).fetchall()
    found = {row[0] for row in atoms}
    bad = {row[0] for row in atoms if row[1] not in scope.crystals or row[2]}
    crystals = {row[0] for row in conn.execute("SELECT id::text FROM crystal WHERE id = ANY(%s::uuid[])", (wanted,))}
    bad |= {c for c in crystals if uuid.UUID(c) not in scope.crystals}
    bad |= refs - found
    return bad


def _guarded_payload(payload, kept=None):
    """Без адресов проверяемых ссылок. Их подписи и все прочие упоминания UUID остаются под общей проверкой."""
    masked, refs, spans = dict(payload), [], {}
    for link in textform.links(payload):
        if not _REF_UUID.fullmatch(link.ref):
            continue
        if kept is not None:
            signature = (link.field, link.slot, link.ref, link.words)
            if not kept[signature]:
                continue
            kept[signature] -= 1
        spans.setdefault((link.field, link.slot), []).append((link.at, link.at + len(link.ref)))
        refs.append(link)
    for (key, slot), addresses in spans.items():
        text = payload[key][slot]
        parts, last = [], 0
        for start, end in addresses:
            parts.extend((text[last:start], " "))
            last = end
        masked[key] = {**masked[key], slot: "".join(parts) + text[last:]}
    return masked, refs


def submit_links(arguments):
    """Аргументы для общего рубежа и адреса ссылок в тексте каждого предложения, отдельно от полей записи."""
    if not isinstance(arguments, dict) or not isinstance(arguments.get("proposals"), list):
        return arguments, {}
    proposals, links = list(arguments["proposals"]), {}
    for i, proposal in enumerate(proposals):
        if not isinstance(proposal, dict) or not isinstance(proposal.get("payload"), dict):
            continue
        payload, refs = _guarded_payload(proposal["payload"])
        if refs:
            proposals[i] = {**proposal, "payload": payload}
            links[i] = refs
    return {**arguments, "proposals": proposals}, links


def added_links(conn, proposal, refs):
    """Ссылки, которых не было в версии, от которой начата правка."""
    try:
        rid = uuid.UUID(str(proposal.get("record_id")))
    except ValueError:
        return refs
    base = proposal.get("base_revision")
    base = base if type(base) is int and 0 < base < 2**31 else 0
    row = conn.execute(
        "SELECT r.payload FROM atom a JOIN atom_revision r ON r.atom_id = a.id "
        f"WHERE a.id = %s AND {visibility.sql('a')} AND {visibility.revision_sql('r')} "
        "AND r.review_state <> 'declined' AND (%s = 0 OR r.n = %s) "
        "ORDER BY r.review_state = 'pending', r.n DESC LIMIT 1", (rid, base, base)).fetchone()
    if not row:
        return refs
    kept = Counter((link.ref, link.words) for link in textform.links(row[0]))
    added = []
    for link in refs:
        if kept[link.ref, link.words]:
            kept[link.ref, link.words] -= 1
        else:
            added.append(link)
    return added


def check_submit_links(conn, arguments, links):
    """Адреса из вызова MCP, после проверки record_id."""
    if not links:
        return
    proposals = arguments["proposals"]
    added = {i: added_links(conn, proposals[i], refs) for i, refs in links.items()}
    check_text_links(conn, proposals, added)


def check_text_links(conn, proposals, added, *, crystal=None, agent=""):
    """В отказе только место ссылки, одинаково для чужого и отсутствующего."""
    from .check import level1
    from .service import problems

    targets = {link.ref for group in added.values() for link in group}
    if not targets:
        return
    visible = (level1.visible_text_refs(conn, targets) if crystal is None
               else level1.forwarded_text_refs(conn, crystal, targets, agent))
    issues = []
    for i, refs in added.items():
        name = proposals[i]["payload"].get("ref")
        label = name if isinstance(name, str) and level1.NAME.fullmatch(name) else f"proposals[{i}]"
        for link in refs:
            if link.ref in visible:
                continue
            issues.append({"code": "ref_unknown", "severity": "violation", "ref": label,
                           "path": f"{link.field}.{link.slot}", "message": level1.unknown_link(link.number)})
    if issues:
        raise problems.Problem(422, "check_rejected", "Check the links in the text.", issues=issues, warnings=[])


def check_inputs(conn: psycopg.Connection, scope: Scope, tool: str, arguments) -> None:
    """Аргументы облачного вызова. Первый рубеж — разрешение и проверки записей под visibility.using (чужое для
    них не существует); здесь — второй: кристалл (невыданный и несуществующий отвечают одинаково), и id записи на местах ссылок (RECORD_KEYS) — только видимой."""
    from .service import problems

    arguments = arguments if isinstance(arguments, dict) else {}
    crystal = arguments.get("crystal")
    if crystal not in (None, ""):
        try:
            chosen = uuid.UUID(str(crystal))
        except ValueError:
            chosen = None
        if chosen not in scope.crystals:
            raise problems.Problem(404, "not_found", "no such crystal")
    # второй рубеж (повтор ревью NEW-1): id записи в аргументах — только видимой записи. Невидимая и
    # несуществующая отвечают одинаково, поэтому проверка не выдаёт, есть ли запись вне выдачи
    named = _record_ids(arguments)
    if named:
        from . import visibility

        seen = {str(r[0]) for r in conn.execute(
            f"SELECT a.id FROM atom a WHERE a.id = ANY(%s::uuid[]) AND {visibility.sql('a')}", (sorted(named),))}
        if named - seen:
            raise problems.Problem(404, "not_found", "no such record")


_RECORD_UUID = re.compile(rf"(?<![A-Za-z]:)(?<!obj:)(?:(?:atm|ent):)?({UUID})", re.IGNORECASE)   # не obj: (файл)
RECORD_KEYS = frozenset({"record_id", "ref", "refs", "src", "dst", "about", "distinct_from", "base", "into",
                         # прочие поля-ссылки тела (canon.REF_FIELDS): через них новая запись тоже указала бы на
                         # скрытую (повтор ревью R4-2)
                         "derived_from", "edition_of", "project", "edition"})
_PREFIXED = re.compile(rf"\b(?:atm|ent):({UUID})", re.IGNORECASE)


def _record_ids(arguments) -> set[str]:
    """UUID в аргументах на местах ссылок на записи (RECORD_KEYS, на любой глубине): голые и atm:/ent:."""
    found: set[str] = set()

    def walk(value, under: bool) -> None:
        if isinstance(value, dict):
            for key, item in value.items():
                walk(item, under or key in RECORD_KEYS)
        elif isinstance(value, list):
            for item in value:
                walk(item, under)
        elif isinstance(value, str):
            # на месте ссылки — голый UUID или atm:/ent:; в любом другом месте (текст тела, aliases, теги) — atm:/ent:
            # тоже: иначе чат вписал бы скрытый id туда, а правка потом вернула бы его на место (R4-2)
            pattern = _RECORD_UUID if under else _PREFIXED
            found.update(m.group(1).lower() for m in pattern.finditer(value))

    walk(arguments, False)
    return found


def _ref_list(key: str, value) -> bool:
    """Поле-список ссылок по канону (canon.ref_fields: about, derived_from) — не любой список строк: aliases, codes
    и tags — свободный текст, и скрытый id в них правка на место не возвращает (повтор ревью R4-2)."""
    from . import canon

    if f"{key}[]" not in canon.ref_fields("atom"):
        return False
    return _ref_items(value)


def _ref_items(value) -> bool:
    """Поле-список ссылок: каждый элемент — ссылка atm:/ent: или словарь с ref."""
    return isinstance(value, list) and bool(value) and all(
        isinstance(item, str) and _REF_UUID.search(item) or isinstance(item, dict) and isinstance(item.get("ref"), str)
        for item in value)


def keep_hidden(conn: psycopg.Connection, proposals):
    """Облачная правка видимой записи (повтор ревью NEW-8). Чат видел запись без ссылок на скрытые записи (clean
    убрал их из списков about, derived_from и подобных и спрятал в тексте). Поля-списки ссылок получают скрытые
    элементы текущей ревизии обратно — запись ничего не теряет. Если скрытая ссылка стоит где-то ещё (текст тела,
    вложенные поля), восстановить её надёжно нельзя: правка отклоняется понятным сообщением, а не сохраняет запись,
    потерявшую данные."""
    from . import api, visibility

    allowed = visibility.current()
    if allowed is None or not isinstance(proposals, list):
        return proposals
    scope = Scope(frozenset(allowed))
    out = []
    for proposal in proposals:
        record_id = proposal.get("record_id") if isinstance(proposal, dict) else None
        payload = proposal.get("payload") if isinstance(proposal, dict) else None
        if record_id is None or not isinstance(payload, dict):
            out.append(proposal)
            continue
        row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (str(record_id),)).fetchone()
        current = row[0] if row else None
        if not isinstance(current, dict):
            out.append(proposal)
            continue
        bad = outside(conn, scope, _ids(current), _ref_ids(current))
        if not bad:
            out.append(proposal)
            continue
        merged = dict(payload)
        kept = Counter((link.field, link.slot, link.ref, link.words) for link in textform.links(payload))
        guarded, _ = _guarded_payload(current, kept)
        for key, value in current.items():
            hidden = [item for item in value if _ids(item) & bad] if _ref_list(key, value) else []
            if hidden:
                mine = merged.get(key) if isinstance(merged.get(key), list) else []
                merged[key] = list(mine) + [item for item in hidden if item not in mine]
                visibility.keep(i for item in hidden for i in _ids(item) & bad)   # проверка пакета их найдёт
            elif _ids(guarded[key]) & bad:
                raise api.Conflict("this record refers to records this app cannot see (in its text or details): "
                                   "edit it in the amemo app, so that nothing it refers to is lost",
                                   code="hidden_references")
        out.append({**proposal, "payload": merged})
    return out


def require_every_crystal(conn: psycopg.Connection, scope: Scope) -> None:
    """Роли графа считаются по всем кристаллам: облачному чату — только если он видит все, кроме тех, куда сервер не
    пускает никого."""
    from .service import problems

    active = {row[0] for row in conn.execute(
        "SELECT id FROM crystal WHERE retired_at IS NULL AND amemo_right_server(id) <> 'deny'")}
    if not active <= scope.crystals:
        raise problems.Problem(403, "off_for_cloud", "graph roles are computed over every crystal: they are "
                               "available only to an app that may read every crystal")


def vocab(conn: psycopg.Connection, scope: Scope, scheme: str, entries: list[dict]) -> list[dict]:
    """Словарь для облачного чата. Понятия установленных пакетов и схемы — общий словарь этой установки; любое
    другое (добавил агент, пришло подборкой — откуда бы ни было) — только если им пользуются записи выданных
    кристаллов (повтор ревью NEW-5). Синхронизация кристаллов понятий не пишет (amemo/sync*.py)."""
    installed = {"schema"} | {r[0] for r in conn.execute("SELECT DISTINCT name FROM pack")}
    agent = [e for e in entries if e.get("pack") not in installed]
    if not agent:
        return entries
    used: set[str] = set()
    if scheme in ("kind", "entity_class"):
        # Apply the grant even when called outside the MCP context. A nested
        # operation still keeps its narrower selection and any revocation.
        with visibility.using(scope.crystals):
            used = {r[0] for r in conn.execute(
                f"SELECT DISTINCT a.kind FROM atom a WHERE {visibility.sql('a')}")}
    return [e for e in entries if e.get("pack") in installed or e.get("code") in used]


_WHOLE = re.compile(rf"(?:(?:atm|ent):)?({UUID})", re.IGNORECASE)
HIDDEN = "hidden"


def clean(conn: psycopg.Connection, scope: Scope, data, *, strict: bool = False):
    """Ответ без чужого. Строка, которая сама есть ссылка или UUID чужого, делает свой элемент списка (или ключ
    словаря) чужим — он убирается снизу вверх; упоминание чужого внутри текста заменяется на «hidden». Если чужое
    имя осталось там, где убрать нечего, — OutsideGrant (ответ не отдаётся)."""
    bad = outside(conn, scope, _ids(data), _ref_ids(data))
    if not bad:
        return data

    def whole_bad(text: str) -> bool:
        if strict:                                 # ошибки: любое упоминание чужого — вся строка чужая
            return any(m.group(0).lower() in bad for m in _UUID.finditer(text))
        match = _WHOLE.fullmatch(text.strip())
        return match is not None and match.group(1).lower() in bad

    def tainted(value) -> bool:
        return any(whole_bad(text) for text in _strings(value))

    def redact(text: str) -> str:
        return _UUID.sub(lambda m: HIDDEN if m.group(0).lower() in bad else m.group(0), text)

    def walk(value):
        if isinstance(value, list):
            kept = []
            for item in value:
                item = walk(item)
                if not tainted(item):
                    kept.append(item)
            return kept
        if isinstance(value, dict):
            kept = {key: walk(item) for key, item in value.items() if not (isinstance(key, str) and whole_bad(key))}
            if strict:                             # ошибки: значение-строка с чужим убирается вместе с ключом
                kept = {key: item for key, item in kept.items() if not (isinstance(item, str) and whole_bad(item))}
            return kept
        if isinstance(value, str) and not whole_bad(value):
            return redact(value)
        return value

    result = walk(data)
    if tainted(result):
        raise OutsideGrant("the answer is about a record or crystal this app has no access to")
    return result
