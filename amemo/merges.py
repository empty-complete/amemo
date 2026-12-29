"""Объединение двух записей одной вещи и его отмена (спецификация 2026-12-15-amemo-duplicates-design, «Объединить»;
план 2026-12-15-amemo-duplicates, решения 5 и 6).

Объединение — один пакет изменений (changeset) от того, кто объединил:
1. остающаяся запись A получает новую ревизию с объединённым текстом (proposal — тело A, названия и тексты B, которых в
   A нет; человек правит названия, другие названия и текст до подтверждения), если он отличается от текущего;
2. вторая запись B получает статус superseded; её ревизии не трогаются;
3. каждая действующая связь B выводится из оборота и создаётся заново с A вместо B — тот же вид, заметка, уверенность,
   автор исходной связи (утверждение его), пакет — объединения; связь между A и B не переносится (dropped), такая же
   действующая связь у A уже есть — повтор схлопнут (collapsed), но машинная уступает связи человека или программы
   (replaced);
4. связь merged_into B → A — переадресация: ключ и id B ведут на A (records.resolve(follow=True)), списки «о чём A»
   включают записи о B (lookup.merged_family);
5. пункты очереди B закрываются (статус superseded), пункты duplicate этой пары — done или obsolete;
6. строка record_merge хранит всё для отмены.

Ничего не удаляется и ни одна ревизия не переписывается: объединение видно в истории обеих записей и в ленте
изменений с автором. Объединяются только две действующие записи одного вида и одного кристалла, не своей копии
командного кристалла (её меняет только сервер команды).

Отмена (undo) — новым пакетом: ревизия A с телом ревизии «до» (с автором того текста), прежний статус B, merged_into
и созданные связи выводятся, исходные связи B создаются заново. Текст A с тех пор правили, или в неё вошла третья
запись — из A уходит только то, что добавило объединение и чего никто не менял (_taken_out), а принесённое и той, что
ещё стоит, остаётся (_among_others); статус A тогда остаётся.
Спрошенное с тех пор о тексте A спрашивается о том, что остаётся (carried.questions), а изменился ли файл — смотрится
у обеих заново.
Связь, которую держит и другое объединение с A, остаётся, пока стоит оно (_links_after).
Невозможна, когда объединение отменено, A сама вошла в другую запись, у A есть ждущая ревизия новее, B уже не заменена
этим объединением или правили карточку документа.

Отмена отмены (again) — то же объединение ещё раз: тот же текст, тот же автор и время первого.
"""
from __future__ import annotations

import json
import re
import uuid

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from . import authorship, duplicates, legacy_entities, names, records, review, search, verbatim
from .catalyst import credits
from .cite import citekeys
from .ids import uuid7

LIVE = duplicates.LIVE
REDIRECT = "merged_into"
EDITABLE = ("label", "aliases", "summary_plain", "body", "description")     # что человек правит в объединённом тексте
RULES = ("same_name", "other_name", "initials", "meaning", "chosen")
CATALYST = "model:amemo-catalyst"      # агент самой программы (identity.SERVICE_PREFIX): клиент им не назовётся
# порядок статусов: объединение моделью не поднимает статус остающейся выше меньшего из двух; ниже всех — спорная
RANK = {"needs_review": 0, "draft": 1, "auto_verified": 2, "verified": 3}
SURENESS = {"confidence": "survivor"}         # уверенность программы в тексте — не о самой вещи: споров о ней нет
MODEL_OK = ("auto_verified", "verified")      # объединяет модель только уже проверенное (решение 7, C1 рецензии)


class MergeError(ValueError):
    """Объединение или отмена невозможны. code — для служб: merge_self, merge_missing, merge_kind, merge_crystal,
    merge_retired, merge_in_team_copy, merge_not_found, merge_not_undoable (why — почему), merge_text."""

    STATUS = {"merge_missing": 404, "merge_not_found": 404, "merge_text": 400, "merge_self": 400}

    def __init__(self, message: str, *, code: str, why: str | None = None, conflicts: list | None = None):
        super().__init__(message)
        self.code, self.why, self.conflicts = code, why, conflicts
        self.status = self.STATUS.get(code, 409)


def _uuid(conn, value, what: str) -> uuid.UUID:
    """atm:<UUID или ключ> или UUID → id записи (без переадресации: объединяют ровно названную запись)."""
    if isinstance(value, str) and ":" in value:
        try:
            return records.resolve(conn, value)[1]
        except records.RecordError as e:
            raise MergeError(f"{what}: {e}", code="merge_missing") from None
    try:
        return records.as_uuid(value, what)
    except records.RecordError as e:
        raise MergeError(str(e), code="merge_missing") from None


def _current(conn, record_id: uuid.UUID) -> tuple[int, uuid.UUID, dict] | None:
    row = conn.execute("SELECT n, id, payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()
    return None if row is None else (row[0], row[1], row[2])


# --- предложенный текст ---

def _key(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def _union(first: list, second: list) -> list:
    out, seen = [], set()
    for v in list(first) + list(second):
        k = _key(v)
        if k not in seen:
            seen.add(k)
            out.append(v)
    return out


# Как каждое поле тела атома (model_v1.AtomPayload) входит в объединённое тело (H2 рецензии): ни одно поле второй
# записи не пропадает молча. tests/test_merges.py сверяет этот словарь со схемой: новое поле без правила — ошибка теста.
FIELD_RULES: dict[str, str] = {
    "ref": "skip",                  # @имя пачки, в хранимом теле его нет
    "key": "survivor",              # ключ второй записи остаётся у неё и ведёт на остающуюся
    "kind": "same",                 # объединяются только записи одного вида
    "label": "label",               # название остающейся; названия второй — в другие названия
    "aliases": "union", "codes": "union", "tags": "union", "about": "union", "sources": "union",
    "attachments": "union", "derived_from": "union", "qualifiers": "union",
    "summary_plain": "text", "body": "text", "description": "text", "retrieval_context": "text",
    "content": "content",           # величины — объединение, одна величина с разными значениями — выбор человека
    "external_ids": "map",          # ключи — объединение, один ключ с разными значениями — выбор человека
    "edition_of": "single", "valid_from": "single", "valid_to": "single", "rank": "single", "scope": "single",
    "basis": "single", "confidence": "single",
    "provenance": "survivor",       # происхождение остающейся; происхождение второй остаётся в её истории
    # карточка документа (литература 4.1): значение поля, его латинская форма и происхождение — одно место
    "bib": "bib", "bib_en": "bib", "bib_by": "bib",
}
BIB = ("bib", "bib_en", "bib_by")


def bib_fields(body: dict) -> dict[str, dict]:
    """Поля карточки по имени поля bib: {поле: {bib: …, bib_en: …, bib_by: …}} — только непустые части."""
    out: dict[str, dict] = {}
    for part in BIB:
        block = body.get(part)
        if isinstance(block, dict):
            for name, value in block.items():
                if value not in (None, [], {}, ""):
                    out.setdefault(name, {})[part] = value
    return out


def bib_blocks(fields: dict[str, dict]) -> dict[str, dict]:
    """Обратно к трём блокам тела; пустой блок не пишется."""
    out: dict[str, dict] = {}
    for name, parts in fields.items():
        for part, value in (parts or {}).items():
            out.setdefault(part, {})[name] = value
    return out
EMPTY = (None, [], {}, "")


def _text_slots(value) -> dict:
    """LangString или прежняя строка (устаревшая форма) — как {слот: текст}."""
    if isinstance(value, str):
        return {"ru": value} if value.strip() else {}
    return {k: v for k, v in (value or {}).items() if isinstance(v, str) and v.strip()} if isinstance(value, dict) \
        else {}


def _paragraphs(text: str) -> list[str]:
    return [p.strip() for p in re.split(r"\n[ \t]*\n", text) if p.strip()]


def _merge_text(va, vb):
    """Текст по языкам: текст A, затем через пустую строку текст B, если не все абзацы B стоят в A целиком (часть
    чужого предложения — не тот же текст; сравнение как есть: «-5 °C» и «5 C» — разные тексты)."""
    ta, tb = _text_slots(va), _text_slots(vb)
    if not tb:
        return va
    out = dict(ta)
    for slot, text in tb.items():
        mine = out.get(slot)
        if not mine:
            out[slot] = text
        elif not set(_paragraphs(text)) <= set(_paragraphs(mine)):
            out[slot] = f"{mine}\n\n{text}"
    return out


def holds_text(a: dict, b: dict) -> bool:
    """Все абзацы текста B (summary_plain, body, description) стоят в тексте A целиком."""
    a, b = search.one_text(a), search.one_text(b)
    return all(set(_paragraphs(text)) <= set(_paragraphs(_text_slots(a.get(field)).get(slot, "")))
               for field in ("summary_plain", "body", "description")
               for slot, text in _text_slots(b.get(field)).items())


def _value_name(v) -> str:
    """Имя величины в споре: свойство и уточнения, например load@temperature=20Cel."""
    if not isinstance(v, dict):
        return _key(v)
    parts = [str(v.get("property"))]
    for q in v.get("qualifiers") or []:
        if isinstance(q, dict):
            parts.append(f"{q.get('property')}={q.get('amount', q.get('value'))}{q.get('unit') or ''}")
        else:
            parts.append(_key(q))
    return "@".join(parts)


def plan(a: dict, b: dict, a_ref: str, b_ref: str, choices: dict | None = None) -> dict:
    """План объединения тел: body — объединённое тело; conflicts — [{field, survivor, retired}] одиночных значений,
    которые различаются и ещё не выбраны (choices: {поле: "survivor" | "retired"}); changes — поля, которые у
    остающейся изменятся; left — поля второй записи, которые останутся только в её истории (ключ, происхождение).
    Слова из description обеих — в body, как при правке (search.one_text): человек видит весь текст."""
    a, b = search.one_text(a), search.one_text(b)
    choices = choices or {}
    body = {k: v for k, v in a.items() if k != "ref"}
    conflicts: list[dict] = []

    def single(field, va, vb):
        if vb in EMPTY or va == vb:
            return va
        if va in EMPTY:
            return vb
        pick = choices.get(field)
        if pick == "retired":
            return vb
        if pick != "survivor":
            conflicts.append({"field": field, "survivor": va, "retired": vb})
        return va

    for field, rule in FIELD_RULES.items():
        va, vb = a.get(field), b.get(field)
        if rule in ("skip", "same", "survivor"):
            continue
        if rule == "label":
            seen = set(names.labels(a)) | set(names.aliases(a))
            aliases = list(a.get("aliases") or [])
            labels_b = list(vb.values()) if isinstance(vb, dict) else ([vb] if isinstance(vb, str) else [])
            for name in labels_b + list(b.get("aliases") or []):
                if isinstance(name, str) and names.norm(name) and names.norm(name) not in seen:
                    seen.add(names.norm(name))
                    aliases.append(name)
            if aliases:
                body["aliases"] = aliases
        elif rule == "union":
            if field == "aliases":
                continue                                # собраны вместе с названиями
            merged = _union(va or [], vb or [])
            if field == "about":
                merged = [r for r in merged if r not in (a_ref, b_ref)]
            if merged:
                body[field] = merged
            else:
                body.pop(field, None)
        elif rule == "text":
            out = _merge_text(va, vb)
            if out not in EMPTY:
                body[field] = out
        elif rule == "map":
            if isinstance(vb, dict):
                out = dict(va) if isinstance(va, dict) else {}
                for k, v in vb.items():
                    out[k] = single(f"{field}.{k}", out.get(k), v)
                body[field] = out
        elif rule == "content":
            if isinstance(vb, dict):
                out = dict(va) if isinstance(va, dict) else {}
                # величина — по свойству вместе с уточнениями (D3 перепроверки): нагрузка при 20 °C и при 40 °C — два
                # значения, оба остаются; спор — только два разных значения одного свойства с одними уточнениями
                def vkey(v):
                    if not isinstance(v, dict):
                        return _key(v)
                    return _key([v.get("property"), v.get("qualifiers") or []])
                mine_values = _union([], out.get("values") or [])
                other_values = _union([], vb.get("values") or [])
                by_key_a: dict[str, list] = {}
                for v in mine_values:
                    by_key_a.setdefault(vkey(v), []).append(v)
                merged_values = list(mine_values)
                seen = {_key(x) for x in merged_values}
                new_by_key: dict[str, list] = {}
                for v in other_values:
                    if _key(v) not in seen:
                        new_by_key.setdefault(vkey(v), []).append(v)
                for k, vs in new_by_key.items():
                    if k in by_key_a and len(by_key_a[k]) == 1:
                        # спор называется свойством вместе с уточнениями (E2) и выбирается отдельно; выбор «retired»
                        # берёт все значения выбывающей с этим ключом
                        mine = by_key_a[k][0]
                        theirs = vs[0] if len(vs) == 1 else vs
                        if single(f"content.values[{_value_name(mine)}]", mine, theirs) is not mine:
                            at = merged_values.index(mine)
                            merged_values[at:at + 1] = vs
                        continue
                    merged_values.extend(vs)
                if merged_values:
                    out["values"] = merged_values
                for part in ("formula", "table"):
                    value = single(f"content.{part}", out.get(part), vb.get(part))
                    if value not in EMPTY:
                        out[part] = value
                body[field] = out
        elif rule == "bib":
            if field != "bib":
                continue                                # латинская форма и происхождение идут вместе с полем
            mine, theirs = bib_fields(a), bib_fields(b)
            merged = dict(mine)
            for name, parts in theirs.items():
                if name == "citation-key" and mine.get(name):
                    continue                            # метка остающейся не меняется; имя второй — в cite_key
                merged[name] = single(f"bib.{name}", mine.get(name), parts)
            blocks = bib_blocks(merged)
            for part in BIB:
                if blocks.get(part):
                    body[part] = blocks[part]
                else:
                    body.pop(part, None)
        elif rule == "single":
            value = single(field, va, vb)
            if value not in EMPTY:
                body[field] = value
    changes = [f for f in FIELD_RULES if f != "ref" and _key(body.get(f)) != _key(a.get(f))]
    left = [f for f in ("key", "provenance") if b.get(f) not in EMPTY and _key(b.get(f)) != _key(a.get(f))]
    return {"body": body, "conflicts": conflicts, "changes": changes, "left": left}


def merged_body(a: dict, b: dict, a_ref: str, b_ref: str) -> dict:
    """Объединённое тело без выбора человека (одиночные значения — остающейся): для предложения и проверок."""
    return plan(a, b, a_ref, b_ref)["body"]


def _with_text(body: dict, text: dict) -> dict:
    """Правка человека поверх предложенного: поля EDITABLE (None или пусто — поля нет)."""
    if not isinstance(text, dict) or set(text) - set(EDITABLE):
        raise MergeError(f"text: an object with only {', '.join(EDITABLE)} is required", code="merge_text")
    out = dict(body)
    for field, value in text.items():
        if value in (None, [], {}, ""):
            out.pop(field, None)
        else:
            out[field] = value
    if not out.get("label"):
        raise MergeError("text: the merged record needs a name (label)", code="merge_text")
    return out


def proposal(conn: psycopg.Connection, survivor, retired) -> dict:
    """Предложенное объединённое тело для экрана: {survivor, retired, body, same, differs} без записи в базу."""
    a, b = _uuid(conn, survivor, "survivor"), _uuid(conn, retired, "retired")
    ca, cb = _current(conn, a), _current(conn, b)
    if ca is None or cb is None:
        raise MergeError("both records need a current revision", code="merge_missing")
    pa = verbatim.overlay(conn, "atom", ca[1], ca[2])
    pb = verbatim.overlay(conn, "atom", cb[1], cb[2])
    same, differs = compare(pa, pb)
    p = plan(pa, pb, f"atm:{a}", f"atm:{b}")
    return {"survivor": f"atm:{a}", "retired": f"atm:{b}", "revision": ca[0], "body": p["body"], "same": same,
            "differs": differs, "conflicts": p["conflicts"], "changes": p["changes"], "left": p["left"]}


COMPARED = tuple(f for f in FIELD_RULES if f not in ("ref", "kind"))


def compare(a: dict, b: dict) -> tuple[list[str], list[str]]:
    """Поля, равные и различные у двух тел (из COMPARED, только заполненные хотя бы у одного)."""
    a, b = search.one_text(a), search.one_text(b)
    same, differs = [], []
    for field in COMPARED:
        va, vb = a.get(field), b.get(field)
        if va in (None, [], {}) and vb in (None, [], {}):
            continue
        (same if _key(va) == _key(vb) else differs).append(field)
    return same, differs


# --- объединение ---

def _check_pair(conn, rows: dict, a: uuid.UUID, b: uuid.UUID) -> None:
    for record_id in (a, b):
        if record_id not in rows:
            raise MergeError(f"atm:{record_id}: no such record", code="merge_missing")
    (_, kind_a, home_a, status_a), (_, kind_b, home_b, status_b) = rows[a], rows[b]
    if kind_a != kind_b:
        raise MergeError(f"atm:{a} is a {kind_a} and atm:{b} is a {kind_b}: only records of one kind are merged",
                         code="merge_kind")
    if home_a != home_b:
        raise MergeError("the records are in different crystals: only records of one crystal are merged",
                         code="merge_crystal")
    for record_id, status in ((a, status_a), (b, status_b)):
        if status not in LIVE:
            raise MergeError(f"atm:{record_id} is not live (status {status}): only live records are merged",
                             code="merge_retired")
    if duplicates.team_copy(conn, home_a):
        raise MergeError("the records belong to a connected cloud crystal: merge them on the team server",
                         code="merge_in_team_copy")


def _open_items(conn, a: uuid.UUID, b: uuid.UUID) -> list[dict]:
    """Открытые пункты очереди обеих записей и пункты duplicate, где одна из них — пара: что объединение может
    закрыть."""
    rows = conn.execute("SELECT id, record_id, reason, details, changeset_id, created_by FROM review_item "
                        "WHERE state IN ('queued', 'claimed') AND (record_id = ANY(%(ids)s::uuid[]) OR "
                        "(reason = 'duplicate' AND details->>'pair' = ANY(%(refs)s)))",
                        {"ids": [str(a), str(b)], "refs": [f"atm:{a}", f"atm:{b}"]}).fetchall()
    return [{"id": str(r[0]), "record_id": str(r[1]), "reason": r[2], "details": r[3],
             "changeset_id": str(r[4]) if r[4] else None, "created_by": r[5]} for r in rows]


def _reopen(conn, items: list[dict], at) -> int:
    """Вернуть в очередь закрытые объединением пункты: новые пункты той же причины и с теми же сведениями на
    текущей ревизии записи (закрытый пункт не открывается — таблица это запрещает). Файлы смотрятся заново
    (_ask_changed)."""
    count = 0
    for i in items:
        if i["reason"] == "source_changed":
            continue
        cur = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (i["record_id"],)).fetchone()
        if cur is None:
            continue
        made = review.insert_item(conn, "atom", uuid.UUID(i["record_id"]), cur[0], i["reason"],
                                  changeset_id=uuid.UUID(i["changeset_id"]) if i["changeset_id"] else None,
                                  details=i["details"] or {}, agent=i["created_by"], at=at)
        count += made is not None
    return count


def _ask_changed(conn, record_id: uuid.UUID, *, agent: str, at) -> int:
    """«Файл изменился» — заново по источникам текущего текста: пока карточка была в другой, у файла могла выйти новая
    версия. Последний такой вопрос о записи решён — о тех же версиях больше не спрашивают."""
    last = conn.execute("SELECT state, details->'objects' FROM review_item WHERE record_id = %s "
                        "AND reason = 'source_changed' ORDER BY created_at DESC, id DESC LIMIT 1",
                        (record_id,)).fetchone()
    told = {(o["object"], o["to"]) for o in last[1] or []} if last and last[0] == "done" else set()
    revision = _current(conn, record_id)[1]
    stale = [x for x in review._stale_sources(conn, "atom", revision) if (f"obj:{x[0]}", x[2]) not in told]
    return int(bool(stale) and review.insert_item(conn, "atom", record_id, revision, "source_changed",
                                                  changeset_id=None, details=review.source_changed_details(stale),
                                                  agent=agent, at=at) is not None)


def _check_scope(conn, a, b, *, judged: bool = False):
    """The pair and the complete set of rows a merge would rewrite must be authorized. judged — a visible link of a
    person or a program goes along with its author and note (duplicates.judge_blocker has looked at them)."""
    from . import link_review, visibility
    from .maintenance import access

    if visibility.current() is None:
        return
    ids = [a, b]
    # Block new incident foreign keys and protect other endpoints from concurrent privacy changes.
    conn.execute("SELECT id FROM atom WHERE id=ANY(%s) ORDER BY id FOR UPDATE", (ids,)).fetchall()
    conn.execute("SELECT id FROM atom WHERE id IN (SELECT CASE WHEN src_atom=%s THEN dst_atom ELSE src_atom END "
                 "FROM link WHERE retired_at IS NULL AND %s IN (src_atom,dst_atom)) ORDER BY id FOR SHARE",
                 (b, b)).fetchall()
    published = ("TRUE" if judged else "l.agent=%(publisher)s AND EXISTS (SELECT 1 FROM link_proposal p WHERE "
                 f"p.link_id=l.id AND p.state='published' AND p.link_created AND {link_review.visible_proposal()})")
    unavailable = conn.execute(
        f"SELECT 1 FROM atom a JOIN atom_current c ON c.atom_id=a.id WHERE a.id=ANY(%(ids)s) "
        f"AND NOT ({visibility.sql('a')} AND {access.references_sql('c.payload')}) "
        "UNION ALL SELECT 1 FROM link l WHERE l.retired_at IS NULL AND %(retired)s IN (l.src_atom,l.dst_atom) "
        f"AND NOT ({published} "
        f"AND {visibility.edge_sql('l.src_atom', 'l.dst_atom')} AND {access.references_sql('l.qualifiers')} "
        f"AND {access.references_sql('l.note')}) "
        "UNION ALL SELECT 1 FROM review_item ri WHERE ri.state IN ('queued','claimed') "
        "AND (ri.record_id=ANY(%(ids)s) OR ri.details->>'pair'=ANY(%(refs)s)) "
        f"AND NOT {review.visible_item()} LIMIT 1",
        {"ids": ids, "retired": b, "publisher": link_review.PUBLISHER, "refs": [f"atm:{a}", f"atm:{b}"]}).fetchone()
    if unavailable:
        raise MergeError("merge unavailable in this selection", code="merge_not_clear")


def _check_model_merge(conn, rows: dict, a: uuid.UUID, b: uuid.UUID) -> None:
    """Объединение моделью (C1 рецензии): только уже проверенные записи (verified или auto_verified), ни у одной нет
    открытого пункта очереди любой причины и ревизии, ждущей решения, и человек не развёл ни одну из вошедших в них;
    иначе пара только предлагается человеку."""
    for record_id in (a, b):
        if rows[record_id][3] not in MODEL_OK:
            raise MergeError(f"atm:{record_id} is not checked yet (status {rows[record_id][3]}): a model only proposes "
                             "this merge", code="merge_not_clear", why="unchecked")
    if conn.execute("SELECT 1 FROM review_item WHERE record_id = ANY(%s::uuid[]) AND state IN ('queued', 'claimed')",
                    ([str(a), str(b)],)).fetchone():
        raise MergeError("a record of the pair waits in the review queue: a model only proposes this merge",
                         code="merge_not_clear", why="review_item")
    if conn.execute("SELECT 1 FROM atom_revision WHERE atom_id = ANY(%s::uuid[]) AND review_state = 'pending'",
                    ([str(a), str(b)],)).fetchone():
        raise MergeError("a record of the pair has a revision waiting for a decision: a model only proposes this merge",
                         code="merge_not_clear", why="pending")
    if duplicates._parted(conn, a, b) == "person":
        raise MergeError("a person said that these are different: a model does not merge them", code="merge_not_clear",
                         why="person")


def _symmetric(conn) -> set[str]:
    return {code for (code,) in conn.execute(
        "SELECT code FROM concept WHERE scheme = 'rel' AND (data->>'symmetric')::boolean IS TRUE")}


def _insert_link(conn, link_id, rel, src, dst, note, qualifiers, confidence, cs, agent, at) -> None:
    conn.execute("INSERT INTO link (id, rel, src_atom, dst_atom, note, qualifiers, confidence, changeset_id, agent, "
                 "created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                 (link_id, rel, src, dst, None if note is None else Jsonb(note),
                  None if qualifiers is None else Jsonb(qualifiers), confidence, cs, agent, at))


def _retire(conn, link_ids: list, cs, at, why: str) -> None:
    if link_ids:
        conn.execute("UPDATE link SET retired_at = greatest(%s, created_at), retired_by = %s "
                     "WHERE id = ANY(%s::uuid[]) AND retired_at IS NULL", (at, cs, [str(x) for x in link_ids]))
        records._unpublish(conn, link_ids, why, at)


def _move_links(conn, a: uuid.UUID, b: uuid.UUID, cs, at) -> list[dict]:
    """Действующие связи B → такие же с A (решение 5, п. 3); ответ — [{from, to, how}] для отмены."""
    from .link_review import PUBLISHER

    ends_sql = "SELECT id FROM link WHERE retired_at IS NULL AND (src_atom = ANY(%(ids)s) OR dst_atom = ANY(%(ids)s))"
    records._lock_published(conn, ends_sql, {"ids": [a, b]})
    rows = conn.execute("SELECT id, rel, src_atom, dst_atom, note, qualifiers, confidence, agent FROM link "
                        "WHERE retired_at IS NULL AND (src_atom = %s OR dst_atom = %s) ORDER BY id FOR UPDATE",
                        (b, b)).fetchall()
    symmetric = _symmetric(conn)
    _retire(conn, [r[0] for r in rows], cs, at, "merged")
    moved = []
    for link_id, rel, src, dst, note, qualifiers, confidence, agent in sorted(rows, key=lambda r: r[7] == PUBLISHER):
        new_src, new_dst = (a if src == b else src), (a if dst == b else dst)
        if new_src == new_dst:
            moved.append({"from": str(link_id), "to": None, "how": "dropped"})
            continue
        ends = [(new_src, new_dst)] + ([(new_dst, new_src)] if rel in symmetric else [])
        existing = records._active_link(conn, rel, ends)
        if existing is not None and (agent == PUBLISHER or conn.execute(
                "SELECT agent FROM link WHERE id = %s", (existing,)).fetchone()[0] != PUBLISHER):
            moved.append({"from": str(link_id), "to": str(existing), "how": "collapsed"})
            continue
        if existing is not None:              # такая же машинная уходит: слова и автор — у связи человека или программы
            _retire(conn, [existing], cs, at, "merged")
            moved.append({"from": str(existing), "to": None, "how": "replaced"})
        new_id = uuid7()
        _insert_link(conn, new_id, rel, new_src, new_dst, note, qualifiers, confidence, cs, agent, at)
        moved.append({"from": str(link_id), "to": str(new_id), "how": "moved"})
    return moved


def _close_items(conn, a: uuid.UUID, b: uuid.UUID, review_item, at, *, leaving: bool = False) -> None:
    """Пункт, из которого объединили, — done; другие открытые пункты duplicate этой пары или с B — obsolete. leaving —
    только пункты с B: остающаяся ещё ждёт ответа о других."""
    open_, gone = list(review.OPEN), [b] if leaving else [a, b]
    if review_item is not None:
        conn.execute("UPDATE review_item SET state = 'done', closed_at = %s, claimed_by = NULL, claimed_until = NULL "
                     "WHERE id = %s AND state = ANY(%s) AND reason='duplicate' AND "
                     "((record_id=%s AND details->>'pair'=%s) OR (record_id=%s AND details->>'pair'=%s))",
                     (at, records.as_uuid(review_item, "review_item"), open_, a, f"atm:{b}", b, f"atm:{a}"))
    conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = %s WHERE reason = 'duplicate' "
                 "AND state = ANY(%s) AND (record_id = ANY(%s::uuid[]) OR details->>'pair' = ANY(%s))",
                 (at, open_, [str(x) for x in gone], [f"atm:{x}" for x in gone]))


def _follow(conn, a: uuid.UUID, b: uuid.UUID, was: tuple, theirs, new_id, *, agent: str, at) -> None:
    """Метки, ссылки и сверенные цитаты идут за объединённым текстом new_id, и его сравнят с источником, как любой
    другой: у A — как за переименованным тегом (carried.follow; was — её прежний текст: id, номер, тело), от B (её текст
    — theirs) — по одному пункту на причину. «Файл изменился» ставится заново по источникам обеих. Спорный текст одной
    из них снова ждёт сравнения: прежняя пометка была о прежних словах."""
    from . import carried, link_review

    disputed = review.refutations(conn, [was[0], theirs])
    conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = %s WHERE reason = 'source_changed' "
                 "AND state = ANY(%s) AND record_id = ANY(%s::uuid[])", (at, list(review.OPEN), [str(a), str(b)]))
    carried.follow(conn, a, was, new_id, at, same_words=False)
    _quotes_follow(conn, new_id, was[0], theirs)
    marks = conn.execute("SELECT reason, changeset_id, details, created_by, created_at FROM review_item "
                         "WHERE record_id = %s AND state = ANY(%s) AND reason <> 'duplicate' ORDER BY created_at, id",
                         (b, list(review.OPEN))).fetchall()
    if stale := review._stale_sources(conn, "atom", new_id):
        marks.append(("source_changed", None, review.source_changed_details(stale), agent, at))
    if disputed:
        marks.append(("semantic", None, {}, agent, at))
    for reason, changeset, details, by, since in marks:
        review.insert_item(conn, "atom", a, new_id, reason, changeset_id=changeset, details=details or {}, agent=by,
                           at=since)
    link_review.reconcile(conn, atoms=[a])


def _quotes_follow(conn, new_id, *olds) -> None:
    """Итог сверки каждого источника ревизии new_id — у такого же из прежних olds: файл, версия, место, цитата."""
    conn.execute(
        "UPDATE source m SET verdict = p.verdict, page = p.page, anchor = p.anchor, checked_at = p.checked_at "
        "FROM source n LEFT JOIN LATERAL (SELECT s.verdict, s.page, s.anchor, s.checked_at FROM source s "
        "WHERE s.atom_revision_id = ANY(%s::uuid[]) AND s.verdict IS NOT NULL AND s.object_id = n.object_id "
        "AND s.object_version = n.object_version AND s.quote IS NOT DISTINCT FROM n.quote "
        "AND s.selectors IS NOT DISTINCT FROM n.selectors ORDER BY s.checked_at DESC LIMIT 1) p ON true "
        "WHERE n.id = m.id AND m.atom_revision_id = %s", ([str(x) for x in olds], new_id))


def merge(conn: psycopg.Connection, survivor, retired, *, agent: str, text: dict | None = None, auto: bool = False,
          rule: str = "chosen", review_item=None, choices: dict | None = None, files: bool = True,
          editions: list | None = None, again: dict | None = None, judged: bool = False,
          accepted: int | None = None, asked: list[dict] | None = None) -> dict:
    """Объединить retired с survivor одним пакетом (решение 5). text — правка человека (EDITABLE) поверх proposal;
    auto — автоматическое объединение Каталиста (пометка в пакете и в record_merge). Ответ: id объединения,
    changeset_id, survivor, retired, revision (номер текущей ревизии A после), moved. files=False — остающаяся
    теряет собственные источники-файлы (без цитаты) в этой же ревизии («Другая редакция»: файлы — у редакций);
    editions — записи-редакции, сделанные для этого объединения: отмена их убирает (cards-programs-3). again — строка
    отменённого объединения, которое по нажатию человека делается ещё раз (функция again).
    judged — Каталист прочёл обе и ответил «одно и то же» (survivor — старшая, retired — новая, rule — признак пары):
    условие пары проверяется под блокировкой ещё раз (duplicates.judge_blocker), какая остаётся — решает
    duplicates.stays, а словам человека объединение ничего не добавляет (иначе отказ, why = person_text).
    accepted — человек только что принял предложенный Каталистом общий текст остающейся (offer), номер её текста до
    этого: условия те же, что у judged, объединяет человек, а отмена возвращает прежний текст. asked — вопросы, что были
    у обеих до его ответа (_open_items): отмена вернёт и их."""
    records._require_autocommit(conn)
    auto = auto or judged
    by_model = auto and again is None and not judged      # повторить решил человек: проверки и очередь — его
    follow = judged or (auto and again is not None)       # метки обеих идут за объединённым текстом
    read = judged or accepted is not None                 # Каталист прочёл обе: условие пары проверяется ещё раз
    a, b = _uuid(conn, survivor, "survivor"), _uuid(conn, retired, "retired")
    if a == b:
        raise MergeError("a record cannot be merged with itself", code="merge_self")
    if rule not in RULES:
        raise MergeError(f"rule {rule!r}: one of {', '.join(RULES)}", code="merge_text")
    with conn.transaction():
        records._ensure_agent(conn, agent)
        last = records._lock_many(conn, [("atom", x) for x in sorted([a, b])])
        at = max(records._now(), last)
        if read:
            why = duplicates.judge_blocker(conn, a, b, rule)
            if why is not None:
                raise MergeError(f"Catalyst does not merge this pair: {why}", code="merge_not_clear", why=why)
            kept = duplicates.stays(conn, a, b, _current(conn, a)[2], _current(conn, b)[2])
            if not judged and kept != (a, b):
                raise MergeError(f"atm:{b} is the one that stays now", code="merge_not_clear", why="other_stays")
            a, b = kept
        rows = {r[0]: r for r in conn.execute("SELECT id, kind, crystal, status FROM atom WHERE id = ANY(%s::uuid[])",
                                              ([str(a), str(b)],))}
        _check_scope(conn, a, b, judged=read)
        _check_pair(conn, rows, a, b)
        if by_model:
            _check_model_merge(conn, rows, a, b)
        ca, cb = _current(conn, a), _current(conn, b)
        if ca is None or cb is None:
            raise MergeError("both records need a current revision", code="merge_missing")
        reason = (f"Catalyst read both and merged a duplicate: atm:{b} into atm:{a}" if judged
                  else f"Catalyst merged an obvious duplicate: atm:{b} into atm:{a}" if auto
                  else f"merge atm:{b} into atm:{a}")
        author_b = conn.execute(f"SELECT coalesce({authorship.text_agent_sql('r.atom_id', 'r.n')}, c.agent) "
                                "FROM atom_current r JOIN changeset c ON c.id = r.changeset_id "
                                "WHERE r.atom_id = %s", (b,)).fetchone()[0]
        if author_b != agent:                 # текст второй записи — её автора, а не того, кто объединил
            reason += f"; the text taken from atm:{b} was written by {author_b}"
        if again is not None:
            [reason] = conn.execute("SELECT reason FROM changeset WHERE id = %s", (again["changeset_id"],)).fetchone()
        cs = records._new_changeset(conn, agent=agent, activity=None, reason=reason, state="approved",
                                    check_report=None, at=at)
        pa = verbatim.overlay(conn, "atom", ca[1], ca[2])
        pb = verbatim.overlay(conn, "atom", cb[1], cb[2])
        if again is not None:
            body = _text_at(conn, a, again["survivor_after"])
        else:
            p = plan(pa, pb, f"atm:{a}", f"atm:{b}", SURENESS if read else None if auto else choices)
            if p["conflicts"]:
                fields = ", ".join(c["field"] for c in p["conflicts"])
                raise MergeError(f"the records differ in {fields}: choose which value stays (choices)",
                                 code="merge_choice_required", conflicts=p["conflicts"])
            body = _by_word(conn, a, pa, pb, p) if read else p["body"]
        if not files:
            body["sources"] = [s for s in body.get("sources") or [] if s.get("quote")
                               or not str(s.get("object", "")).startswith("obj:")]
            if not body["sources"]:
                body.pop("sources")
        if text is not None:
            body = _with_text(body, text)
        was = {k: v for k, v in pa.items() if k != "ref"}
        if _key(body) == _key(search.one_text(was)):
            body = was                        # слова те же: они остаются, где были, и новой ревизии нет
        body = legacy_entities.as_atom_payload(body)
        planned = records._Planned(records.Item("atom", body, a), a, f"atm:{a}", new=False, crystal=rows[a][2])
        records._prepare_body(conn, planned, {})
        open_before = [] if by_model else asked or _open_items(conn, a, b)
        rev = records._write_revision(conn, planned, cs, agent, reason, at, links=not follow)
        if not by_model:                      # модель пункты очереди не закрывает и не решает
            _close_items(conn, a, b, review_item, at, leaving=follow or read)
        if follow and rev.created:
            _follow(conn, a, b, (ca[1], ca[0], ca[2]), cb[1], rev.revision_id, agent=agent, at=at)
        records.set_status_locked(conn, "atom", b, "superseded", agent=agent, reason=f"merged into atm:{a}", at=at)
        low = rows[a][3]
        if auto and again is not None:
            low = _status_after(conn, again)
        elif auto and (rev.created or not judged):
            # текст менее проверенной записи вошёл в остающуюся: её статус — не выше меньшего из двух
            low = min(low, rows[b][3], key=RANK.__getitem__)
        records.set_status_locked(conn, "atom", a, low, agent=agent, reason=reason, at=at)
        moved = _move_links(conn, a, b, cs, at)
        moved += [{"from": str(e), "to": None, "how": "edition"} for e in editions or []]
        citekeys.carry(conn, a, b)            # имена слитой карточки остаются именами остающейся (8.3)
        _insert_link(conn, uuid7(), REDIRECT, b, a, None, None, None, cs, agent, at)
        merge_id = uuid7()
        for record_id in (a, b):
            records._refresh(conn, "atom", record_id)
            search.refresh_record(conn, "atom", record_id)
            if not by_model:
                review.close_stale(conn, "atom", record_id, at=at)
        # пункты, которые объединение закрыло, — для отмены (M3 рецензии); пункт, из которого объединили, тоже, но не
        # после ответа Каталиста: отмена — слово человека, и о паре больше не спрашивают
        still = {r[0] for r in conn.execute("SELECT id FROM review_item WHERE id = ANY(%s::uuid[]) "
                                            "AND state IN ('queued', 'claimed')", ([i["id"] for i in open_before],))}
        closed = [i for i in open_before if uuid.UUID(i["id"]) not in still
                  and not (judged and i["id"] == str(review_item))]
        if rows[a][1] == "document" and agent.startswith("person:") and not auto:
            from . import card_pairs
            for item in closed:
                if item["reason"] != "duplicate":
                    continue
                other = item["record_id"]
                if other in (str(a), str(b)):
                    other = (item["details"] or {}).get("pair", "").removeprefix("atm:")
                if other and other not in (str(a), str(b)):
                    # Вопрос о третьей карточке идёт за оставшейся. При отмене вернём исходную пару.
                    item["replacement"] = card_pairs.reoffer(conn, a, uuid.UUID(other), agent=agent)
        conn.execute("INSERT INTO record_merge (id, crystal, kind, survivor, retired, changeset_id, survivor_before, "
                     "survivor_after, retired_status, survivor_status, moved, closed_items, auto, rule, agent, "
                     "created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                     (merge_id, rows[a][2], rows[a][1], a, b, cs, ca[0] if accepted is None else accepted, rev.n,
                      rows[b][3], rows[a][3], Jsonb(moved), Jsonb(closed), auto, rule, agent,
                      again["created_at"] if again else at))
    return {"id": str(merge_id), "changeset_id": str(cs), "survivor": f"atm:{a}", "retired": f"atm:{b}",
            "revision": rev.n, "moved": [x for x in moved if x["how"] != "replaced"], "auto": auto}


def _by_word(conn, a: uuid.UUID, pa: dict, pb: dict, p: dict) -> dict:
    """Текст остающейся после ответа Каталиста (p — план тел pa и pb). Слов человека объединение не пишет: другое имя
    и теги уходящей остаются в её истории, а большего без его согласия не добавить. У двух программ — общий текст с
    меньшей уверенностью из двух."""
    if duplicates._touched_by_person(conn, a):
        if set(p["changes"]) - {"aliases", "tags", "confidence"}:
            raise MergeError("the union would add to the words of a person", code="merge_not_clear", why="person_text")
        return {k: v for k, v in pa.items() if k != "ref"}
    sure = [x["confidence"] for x in (pa, pb) if x.get("confidence") is not None]
    if set(p["changes"]) <= {"confidence"}:
        return {k: v for k, v in pa.items() if k != "ref"}
    return p["body"] if len(sure) < 2 else p["body"] | {"confidence": min(sure)}


def offer(conn: psycopg.Connection, older, newer, *, rule: str) -> uuid.UUID | None:
    """Каталист ответил «одно и то же», но объединение добавило бы к словам человека (merge, why = person_text): общий
    текст становится правкой остающейся, которая ждёт его решения. «Принять» объединяет пару тут же (review._apply:
    details.double — вторая запись), отказ снимает вопрос, пока его слова те же (duplicates.judge_blocker). В транзакции
    вызывающего, обе записи заблокированы. Ответ — ждущая ревизия; None — такой текст у карточки уже есть."""
    cur = {x: _current(conn, x) for x in (older, newer)}
    a, b = duplicates.stays(conn, older, newer, cur[older][2], cur[newer][2])
    pa, pb = (verbatim.overlay(conn, "atom", cur[x][1], cur[x][2]) for x in (a, b))
    body = plan(pa, pb, f"atm:{a}", f"atm:{b}", SURENESS)["body"]
    if pa.get("confidence") is None:
        body.pop("confidence", None)          # уверенность программы в её тексте — не слова человека
    made = records.commit(conn, [records.Item("atom", legacy_entities.as_atom_payload(body), a,
                                              review_state="pending")],
                          agent=CATALYST, reason=f"Catalyst read both: atm:{b} is the same as atm:{a}")
    [rev] = made.revisions
    if not rev.created:
        return None
    _quotes_follow(conn, rev.revision_id, cur[a][1], cur[b][1])
    review.insert_item(conn, "atom", a, rev.revision_id, "edit", changeset_id=made.changeset_id,
                       details={"double": f"atm:{b}", "rule": rule}, agent=CATALYST, at=records._now())
    if stale := review._stale_sources(conn, "atom", rev.revision_id):         # «файл изменился» идёт и за общим текстом
        review.insert_item(conn, "atom", a, rev.revision_id, "source_changed", changeset_id=None,
                           details=review.source_changed_details(stale), agent=CATALYST, at=records._now())
    return rev.revision_id


# --- отмена ---

def _row(conn, merge_id, *, lock: bool = False) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        row = cur.execute("SELECT * FROM record_merge WHERE id = %s" + (" FOR UPDATE" if lock else ""),
                          (records.as_uuid(merge_id, "merge"),)).fetchone()
    if row is None:
        raise MergeError(f"no merge {merge_id}", code="merge_not_found")
    return row


def _why_not(conn, m: dict) -> str | None:
    """Почему отмена невозможна (решение 6): already_undone, merged_again, edited_later, status_changed, edition_cited; None — можно."""
    if m["undone_at"] is not None:
        return "already_undone"
    a, b = m["survivor"], m["retired"]
    status_a = conn.execute("SELECT status FROM atom WHERE id = %s", (a,)).fetchone()[0]
    if status_a not in LIVE:
        return "merged_again" if records.merged_into(conn, a) is not None else "status_changed"
    # a revision that waits for a decision was written over the joined text
    newer = conn.execute("SELECT 1 FROM atom_revision WHERE atom_id = %s AND n > %s AND review_state = 'pending'",
                         (a, m["survivor_after"])).fetchone()
    if newer is not None:
        return "edited_later"
    # the fields of a document card are values, not words: what the merge added is not taken out of an edited one.
    # The undo of a later merge into the same record puts back the text this merge left: that is not an edit
    current = _current(conn, a)
    if current is None or ("bib" in current[2] and not authorship.text_stands(conn, a, m["survivor_after"])):
        return "edited_later"
    status_b = conn.execute("SELECT status FROM atom WHERE id = %s", (b,)).fetchone()[0]
    if status_b != "superseded" or records.merged_into(conn, b) != a:
        return "status_changed"
    # an edition this merge made, which a live record already names as the holder of its quote: retired by the
    # undo, that quote would lead to the wrong work (cards-programs-3)
    made = _editions(m)
    if made and conn.execute(
            "SELECT 1 FROM source s JOIN atom_current r ON r.id = s.atom_revision_id JOIN atom x ON x.id = r.atom_id "
            "WHERE s.edition_id = ANY(%s::uuid[]) AND x.id <> ALL(%s::uuid[]) AND x.status = ANY(%s) LIMIT 1",
            (made, made, list(LIVE))).fetchone() is not None:
        return "edition_cited"
    return None


def _editions(m: dict) -> list[uuid.UUID]:
    return [uuid.UUID(x["from"]) for x in m["moved"] if x.get("how") == "edition"]


UNDO_WHY = {"already_undone": "the merge is already undone",
            "merged_again": "the remaining record was merged into another one since",
            "edited_later": "the remaining record was edited since",
            "status_changed": "the status of one of the records changed since",
            "edition_cited": "a record already cites an edition this merge made"}


def undoable(conn: psycopg.Connection, merge_id) -> tuple[bool, str | None]:
    """Можно ли отменить объединение сейчас: (True, None) или (False, почему)."""
    why = _why_not(conn, _row(conn, merge_id))
    return why is None, why


def _without(text: str, gone: set[int]) -> str:
    """text без абзацев с этими номерами (счёт _paragraphs); пустые строки между остальными — как были."""
    if not gone:
        return text
    kept, between, n = "", "", 0
    for i, piece in enumerate(re.split(r"(\n[ \t]*\n)", text)):
        if i % 2 or not piece.strip():
            between += piece
            continue
        if n not in gone:
            kept += (between if kept else "") + piece
        between, n = "", n + 1
    return kept


def _taken_out(joined: dict, now: dict, before: dict) -> dict:
    """Нынешний текст записи (now) без того, что добавило объединение (joined — что оно оставило, before — что было до
    него) и чего с тех пор никто не менял. Добавленные абзацы, которые ещё стоят как были, уходят; остальное — слияние
    трёх текстов, и спорное место остаётся как есть."""
    from .versions import merge as versions_merge          # этот модуль сам опирается на merges

    joined, now, before = (dict(search.one_text(x)) for x in (joined, now, before))
    for field in (f for f, rule in FIELD_RULES.items() if rule == "text"):
        left, present, was = (_text_slots(x.get(field)) for x in (joined, now, before))
        for slot, text in list(left.items()):
            whole, there, own = (_paragraphs(x) for x in (text, present.get(slot, ""), was.get(slot, "")))
            to_own, to_there = versions_merge._opcodes(whole, own), versions_merge._opcodes(whole, there)
            if to_own is None or to_there is None:
                continue
            added = {i for tag, i1, i2, _, _ in to_own if tag == "delete" for i in range(i1, i2)}
            intact = {j1 + i - i1 for tag, i1, i2, j1, _ in to_there if tag == "equal"
                      for i in range(i1, i2) if i in added}
            left[slot], present[slot] = _without(text, added), _without(present.get(slot, ""), intact)
        for x, slots in ((joined, left), (now, present), (before, was)):
            x[field] = {k: v for k, v in slots.items() if v}
    out = versions_merge.merge3(joined, now, before).body
    for field in ("confidence", "scope"):     # их слияние трёх текстов не трогает (scope — частью)
        if _key(now.get(field)) == _key(joined.get(field)):
            out.pop(field, None)
            if before.get(field) not in EMPTY:
                out[field] = before[field]
    return out


def _among_others(conn, m: dict, joined: dict, before: dict, since) -> tuple[dict, dict]:
    """joined и before объединения m (его время — since), когда в A входили и другие карточки. Принесённое и той, что
    ещё стоит, есть в обоих: оно остаётся. Принесённого объединением, которое было раньше m и уже отменено, в before
    нет: если оно ещё стоит, то только ради карточек, что оставались, и уходит с последней из них."""
    a = m["survivor"]
    others = conn.execute("SELECT o.retired, o.survivor_before, o.survivor_after, o.undone_at, c.created_at "
                          "FROM record_merge o JOIN changeset c ON c.id = o.changeset_id WHERE o.survivor = %s "
                          "AND o.id <> %s ORDER BY c.created_at DESC, o.id DESC", (a, m["id"])).fetchall()
    for _, first, last, undone_at, at in others:
        if undone_at is not None and at < since < undone_at:
            if first != last:
                before = _taken_out(_text_at(conn, a, last), before, _text_at(conn, a, first))
            since = at
    for other, _, _, undone_at, _ in reversed(others):
        if undone_at is None:
            _, revision, payload = _current(conn, other)
            card = {**verbatim.overlay(conn, "atom", revision, payload), "confidence": None}
            joined, before = (merged_body(x, card, f"atm:{a}", f"atm:{other}") for x in (joined, before))
    return joined, before


def _links_after(conn, a: uuid.UUID, leaving: uuid.UUID) -> tuple[list[uuid.UUID], list[uuid.UUID]]:
    """Связи без объединения leaving с остающейся a: (какие у неё уходят, какие возвращаются обеим). Уходит та, что
    есть у a только от объединений, когда ни одно из стоящих её не переносило и не схлопывало с ней свою; собственная
    связь a не уходит никогда. Возвращаются исходные связи второй записи и машинная связь a, которой ушедшая пришла на
    смену (replaced), — если и она не от отменённого объединения. Отмена создаёт связь заново, с другим id: такая копия
    — та же самая связь."""
    rows = conn.execute("SELECT id, survivor, undone_at IS NULL, undone_by, moved FROM record_merge "
                        "WHERE %s IN (survivor, retired) ORDER BY created_at, id", (a,)).fetchall()
    links = {str(link): (tuple(ends), changeset, retired_by) for link, *ends, changeset, retired_by in conn.execute(
        "SELECT id, rel, src_atom, dst_atom, changeset_id, retired_by FROM link WHERE src_atom = %(a)s "
        "OR dst_atom = %(a)s", {"a": a})}
    into = [(merge, stands and merge != leaving, moved) for merge, survivor, stands, _, moved in rows if survivor == a]
    # машинная связь → та, что пришла ей на смену: её строка в moved стоит следом
    after = {x["from"]: y["to"] for _, _, moved in into for x, y in zip(moved, moved[1:]) if x["how"] == "replaced"}
    undone = {by: [x["from"] for x in moved] for _, _, _, by, moved in rows if by is not None}
    first = {}                                            # копия → связь, которую она повторяет
    for link, (ends, changeset, _) in links.items():
        if changeset in undone:
            left = undone[changeset] + [x for x, y in after.items() if y in links and links[y][2] == changeset]
            first |= {link: x for x in left if x != link and x in links and links[x][0] == ends}

    def root(link: str) -> str:
        while link in first:
            link = first[link]
        return link

    made = {root(x["to"]) for _, _, moved in into for x in moved if x["how"] == "moved"}
    nobodys = made - {root(x["to"]) for _, stands, moved in into if stands
                      for x in moved if x["how"] in ("moved", "collapsed")}
    gone = [link for link, (_, _, retired_by) in links.items() if retired_by is None and root(link) in nobodys]
    ended = {root(link) for link in gone}
    back = [x["from"] for merge, _, moved in into if merge == leaving
            for x in moved if x["how"] in ("moved", "collapsed", "dropped")]
    back += [x for x, y in after.items() if y in ended]
    return [uuid.UUID(x) for x in gone], [uuid.UUID(x) for x in back if root(x) not in nobodys]


def undo(conn: psycopg.Connection, merge_id, *, agent: str) -> dict:
    """Отменить объединение новым пакетом (решение 6). Ответ: changeset_id отмены, survivor, retired, links —
    сколько исходных связей создано заново."""
    from . import carried, link_review

    records._require_autocommit(conn)
    with conn.transaction():
        records._ensure_agent(conn, agent)
        m = _row(conn, merge_id)
        a, b = m["survivor"], m["retired"]
        last = records._lock_many(conn, [("atom", x) for x in sorted([a, b, *_editions(m)])])
        m = _row(conn, merge_id, lock=True)
        why = _why_not(conn, m)
        if why is not None:
            raise MergeError(f"cannot undo: {UNDO_WHY[why]}", code="merge_not_undoable", why=why)
        at = max(records._now(), last)
        reason = f"undo merge atm:{b} into atm:{a}"
        cs = records._new_changeset(conn, agent=agent, activity=None, reason=reason, state="approved",
                                    check_report=None, at=at)
        [since] = conn.execute("SELECT created_at FROM changeset WHERE id = %s", (m["changeset_id"],)).fetchone()
        stands = authorship.text_stands(conn, a, m["survivor_after"])
        former, before = _revision_at(conn, a, m["survivor_before"])
        n, latest, now = _current(conn, a)
        text, joined = verbatim.overlay(conn, "atom", latest, now), _text_at(conn, a, m["survivor_after"])
        plain, body = (_taken_out(x, text, y) for x, y in (
            (joined, before), _among_others(conn, m, joined, before, since)))
        kept = _key(body) != _key(plain)          # другие карточки что-то держат у A или уже не держат
        stood = stands and not kept               # остаётся ровно то, что было до объединения
        if kept or m["survivor_after"] != m["survivor_before"]:
            source, body = (former, before) if stood else (latest, body)
            plan = records._Planned(records.Item("atom", legacy_entities.as_atom_payload(body), a), a, f"atm:{a}",
                                    new=False, crystal=m["crystal"])
            records._prepare_body(conn, plan, {})
            written = records._write_revision(conn, plan, cs, agent, reason, at, links=False)
            if written.created:               # слова прежние, и автор, сверка цитат и ссылки у них прежние
                credits.copy(conn, written.revision_id, source, restored=stood)
                _quotes_follow(conn, written.revision_id, former, latest)
                # о прежнем тексте спросит _reopen, к нему переходит только спрошенное после объединения; когда в
                # тексте есть и слова другой карточки или позднейшая правка, переходят все вопросы
                carried.questions(conn, a, latest, written.revision_id, since=since if stood else None,
                                  skip=("source_changed",))
                if review.refutations(conn, [source, latest]) and not review.refutations(conn, [written.revision_id]):
                    # пометка была о прежних словах и к этим не перешла: их сравнят заново, как в _follow
                    review.insert_item(conn, "atom", a, written.revision_id, "semantic", changeset_id=None,
                                       details={}, agent=agent, at=at)
                carried.links(conn, a, (latest, n, now), written.revision_id)
        # переадресация выводится этим же пакетом, до смены статуса (иначе её вывела бы смена статуса своим пакетом)
        redirect = [r[0] for r in conn.execute("SELECT id FROM link WHERE rel = %s AND src_atom = %s AND dst_atom = %s "
                                               "AND retired_at IS NULL", (REDIRECT, b, a))]
        gone, back = _links_after(conn, a, m["id"])
        _retire(conn, redirect + gone, cs, at, "merge_undone")
        records.set_status_locked(conn, "atom", b, m["retired_status"], agent=agent, reason=reason, at=at)
        if stood and _status_after(conn, m) == conn.execute("SELECT status FROM atom WHERE id = %s",
                                                             (a,)).fetchone()[0]:
            records.set_status_locked(conn, "atom", a, m["survivor_status"], agent=agent, reason=reason, at=at)
        symmetric = _symmetric(conn)
        restored = 0
        # the edition records of «Другая редакция» go with it: the files are the cards' own again
        for edition_id in _editions(m):
            if conn.execute("SELECT status FROM atom WHERE id = %s", (edition_id,)).fetchone()[0] in LIVE:
                records.set_status_locked(conn, "atom", edition_id, "deprecated", agent=agent, reason=reason, at=at)
                records._refresh(conn, "atom", edition_id)
                search.refresh_record(conn, "atom", edition_id)
        rows = conn.execute("SELECT id, rel, src_atom, dst_atom, note, qualifiers, confidence, agent FROM link "
                            "WHERE id = ANY(%s::uuid[]) ORDER BY id", ([str(x) for x in back],)).fetchall()
        for _, rel, src, dst, note, qualifiers, confidence, link_agent in rows:
            ends = [(src, dst)] + ([(dst, src)] if rel in symmetric else [])
            if records._active_link(conn, rel, ends) is not None:
                continue
            _insert_link(conn, uuid7(), rel, src, dst, note, qualifiers, confidence, cs, link_agent, at)
            restored += 1
        conn.execute("UPDATE record_merge SET undone_at = %s, undone_by = %s WHERE id = %s", (at, cs, m["id"]))
        citekeys.uncarry(conn, a, b)          # имена второй карточки снова только её: bib:метка ведёт к ней
        for record_id in (a, b):
            records._refresh(conn, "atom", record_id)
            search.refresh_record(conn, "atom", record_id)
            review.close_stale(conn, "atom", record_id, at=at)
            records._hide_outdated_links(conn, "atom", record_id)
        link_review.revive(conn, b)
        replacements = [i["replacement"] for i in m["closed_items"] if i.get("replacement")]
        if replacements:
            conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = %s "
                         "WHERE id = ANY(%s::uuid[]) AND state = ANY(%s)", (at, replacements, list(review.OPEN)))
        reopened = _reopen(conn, m["closed_items"], at) + sum(_ask_changed(conn, x, agent=agent, at=at) for x in (a, b))
    return {"changeset_id": str(cs), "survivor": f"atm:{a}", "retired": f"atm:{b}", "links": restored,
            "items": reopened}


def _status_after(conn, m: dict) -> str:
    """Статус, с которым остающуюся оставило объединение m."""
    return conn.execute(
        "SELECT coalesce((SELECT s.status FROM status_log s WHERE s.record_id = %s AND s.changed_at <= c.created_at "
        "ORDER BY s.changed_at DESC, s.id DESC LIMIT 1), %s) FROM changeset c WHERE c.id = %s",
        (m["survivor"], m["survivor_status"], m["changeset_id"])).fetchone()[0]


def _revision_at(conn, record: uuid.UUID, n: int) -> tuple[uuid.UUID, dict]:
    """Ревизия n записи: её id и точный текст."""
    revision, payload = conn.execute("SELECT id, payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                                     (record, n)).fetchone()
    return revision, verbatim.overlay(conn, "atom", revision, payload)


def _text_at(conn, record: uuid.UUID, n: int) -> dict:
    return _revision_at(conn, record, n)[1]


def may_repeat(conn: psycopg.Connection, merge_id) -> bool:
    """Можно ли это отменённое объединение сделать ещё раз (again). Нет — у «Другой редакции» (отмена убирает
    записи-редакции) и когда отмена оставила позднейшие правки: прежнего текста у остающейся уже нет."""
    m = _row(conn, merge_id)
    return m["undone_at"] is not None and _left(conn, m) is None


def standing(conn: psycopg.Connection, merge_id) -> uuid.UUID | None:
    """Действующее объединение, которое стоит за этим: оно само или оно же, сделанное ещё раз после отмены (again:
    время у них одно); None — отменено."""
    row = conn.execute("SELECT o.id FROM record_merge m JOIN record_merge o ON o.survivor = m.survivor "
                       "AND o.retired = m.retired AND o.created_at = m.created_at AND o.undone_at IS NULL "
                       "WHERE m.id = %s", (records.as_uuid(merge_id, "merge"),)).fetchone()
    return row[0] if row else None


def again(conn: psycopg.Connection, merge_id) -> dict:
    """Отменить отмену: то же объединение ещё раз — тот же текст, тот же автор, время первого (в списке «Каталист
    разобрал» оно встаёт на своё место). Только пока обе записи такие, какими их оставила отмена. Ответ — merge."""
    records._require_autocommit(conn)
    with conn.transaction():
        m = _row(conn, merge_id)
        a, b = m["survivor"], m["retired"]
        records._lock_many(conn, [("atom", x) for x in sorted([a, b])])
        m = _row(conn, merge_id, lock=True)
        why = "already_undone" if m["undone_at"] is None or standing(conn, merge_id) else _left(conn, m)
        if why is not None:
            raise MergeError(f"cannot merge again: {AGAIN_WHY[why]}", code="merge_not_undoable", why=why)
        return merge(conn, a, b, agent=m["agent"], auto=m["auto"], rule=m["rule"], again=m)


AGAIN_WHY = {"already_undone": "the merge stands", "status_changed": UNDO_WHY["status_changed"],
             "edited_later": "one of the records was edited since", "edition_cited": "it made editions of a work"}


def _left(conn, m: dict) -> str | None:
    """Почему объединение m не сделать ещё раз: записи уже не такие, какими их оставила отмена; None — можно. У A
    сверяется сам текст, а не время: после отмены этого объединения могли отменить и прежнее с A, и вернуть его."""
    if _editions(m):
        return "edition_cited"
    a, b = m["survivor"], m["retired"]
    status = dict(conn.execute("SELECT id, status FROM atom WHERE id = ANY(%s::uuid[])",
                               ([str(a), str(b)],)).fetchall())
    if (status[a], status[b]) != (m["survivor_status"], m["retired_status"]):
        return "status_changed"
    changed = conn.execute(records._last_change_sql("atom"), {"ids": [b]}).fetchone()[0]
    same = conn.execute("SELECT c.content_hash = r.content_hash AND NOT EXISTS (SELECT 1 FROM atom_revision w "
                        "WHERE w.atom_id = r.atom_id AND w.review_state = 'pending' AND w.recorded_at > %s) "
                        "FROM atom_current c JOIN atom_revision r ON r.atom_id = c.atom_id AND r.n = %s "
                        "WHERE c.atom_id = %s", (m["undone_at"], m["survivor_before"], a)).fetchone()
    return None if same and same[0] and changed <= m["undone_at"] else "edited_later"


def _of_copy(conn, rid: uuid.UUID) -> dict:
    """Своя копия командного кристалла: строк record_merge нет (они на сервере), объединения видны по связям
    merged_into; отменяет сервер (POST /records/{ref}/merge/undo пересылается ему), поэтому id нет (M2 рецензии)."""
    def view(row, ref):
        return {"id": None, "ref": ref, "auto": False, "at": row[1].isoformat(), "undoable": True, "why": None,
                "agent": row[2]}
    into = conn.execute("SELECT l.dst_atom, l.created_at, l.agent FROM link l JOIN atom a ON a.id = l.src_atom "
                        "AND a.status = 'superseded' WHERE l.rel = 'merged_into' AND l.src_atom = %s "
                        "AND l.retired_at IS NULL", (rid,)).fetchone()
    merged = conn.execute("SELECT l.src_atom, l.created_at, l.agent FROM link l JOIN atom a ON a.id = l.src_atom "
                          "AND a.status = 'superseded' WHERE l.rel = 'merged_into' AND l.dst_atom = %s "
                          "AND l.retired_at IS NULL ORDER BY l.created_at", (rid,)).fetchall()
    return {"into": view(into, f"atm:{into[0]}") if into else None,
            "merged": [view(r, f"atm:{r[0]}") for r in merged]}


def live_merge_of(conn: psycopg.Connection, retired) -> uuid.UUID:
    """Действующее объединение, в котором эта запись — вторая; нет — MergeError merge_not_found."""
    row = conn.execute("SELECT id FROM record_merge WHERE retired = %s AND undone_at IS NULL",
                       (records.as_uuid(retired, "retired"),)).fetchone()
    if row is None:
        raise MergeError(f"atm:{retired} is not merged into another record", code="merge_not_found")
    return row[0]


# причина пакета объединения (merge): в своей копии командного кристалла строк record_merge нет, пакет узнаётся по ней
_BATCH = re.compile(r"merge atm:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}) into atm:")


def of_batches(conn: psycopg.Connection, changesets) -> dict[uuid.UUID, dict]:
    """Какие из пакетов changesets объединили две записи: {пакет: {id, retired, undone}}. id — строка record_merge
    (None — объединил сервер, здесь его копия), retired — вторая запись, undone — это объединение уже отменено."""
    ids = [str(cs) for cs in changesets]
    if not ids:
        return {}
    out = {r[0]: {"id": r[1], "retired": r[2], "undone": r[3]} for r in conn.execute(
        "SELECT changeset_id, id, retired, undone_at IS NOT NULL FROM record_merge "
        "WHERE changeset_id = ANY(%s::uuid[])", (ids,)).fetchall()}
    for cs, reason in conn.execute("SELECT id, reason FROM changeset WHERE id = ANY(%s::uuid[]) "
                                   "AND reason LIKE 'merge atm:%%'", (ids,)).fetchall():
        named = _BATCH.match(reason)
        if cs in out or named is None:
            continue
        row = conn.execute("SELECT src_atom, retired_at IS NOT NULL FROM link WHERE rel = %s AND src_atom = %s "
                           "AND changeset_id = %s", (REDIRECT, named.group(1), cs)).fetchone()
        if row is not None:
            out[cs] = {"id": None, "retired": row[0], "undone": row[1]}
    return out


def of_record(conn: psycopg.Connection, record_id) -> dict:
    """Объединения записи для её страницы: into — во что она объединена (действующее объединение, где она вторая),
    merged — что объединено в неё (действующие); у каждого — id, ref другой записи, auto, когда, undoable, why."""
    rid = records.as_uuid(record_id, "record_id")
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute("SELECT * FROM record_merge WHERE (retired = %s OR survivor = %s) AND undone_at IS NULL "
                           "ORDER BY created_at, id", (rid, rid)).fetchall()
    into, merged = None, []
    if not rows and duplicates.team_copy(conn, conn.execute("SELECT crystal FROM atom WHERE id = %s",
                                                             (rid,)).fetchone()[0]):
        return _of_copy(conn, rid)
    for m in rows:
        why = _why_not(conn, m)
        view = {"id": str(m["id"]), "auto": m["auto"], "at": m["created_at"].isoformat(), "undoable": why is None,
                "why": why, "agent": m["agent"]}
        if m["retired"] == rid:
            into = {**view, "ref": f"atm:{m['survivor']}"}
        else:
            merged.append({**view, "ref": f"atm:{m['retired']}"})
    return {"into": into, "merged": merged}
