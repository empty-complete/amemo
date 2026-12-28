"""Уровень 1 автопроверки — схема и шаблон (спецификация подпроекта 3, разд. 1.1, шаги 1–3, и разд. 3).

По порядку:
1. разбор — тело проверяет Pydantic в строгом режиме JSON (AtomPayload, LinkPayload); каждая ошибка —
   отдельное замечание schema; тело, которое не разобралось, дальше не проверяется (Prepared.ok = False);
2. ссылки — @имена пачки, ключи и UUID записей базы: вид и код цели; у правки — статус записи;
3. коды словаря (kind, rel, тип селектора с цепочкой refined_by), правила полей шаблонов, жёсткие
   правила величин (разд. 3.3), правила основания basis и уверенности confidence по агенту (спецификация 3c,
   разд. 2.1–2.2), концы связей (pairs) и правила связей шаблонов (allowed, required).

Правило поля со skip_if_set не применяется, если поле по этому пути у тела непусто (has_source: при basis источник
не обязателен).

Связи для правил шаблонов считаются вместе: связи пачки, поля тела, через которые выражается вид связи (via_field
понятия: about, derived_from), и — для required — действующие связи записи в базе. Симметричная связь исходит
из обоих концов. Уже записанные связи на allowed не перепроверяются: пакет отвечает за то, что предлагает.

База только читается, без блокировок: словари и шаблоны меняются редко, а статус правки, прочитанный здесь,
submit перечитывает под блокировкой в транзакции записи (разд. 1.1). Объекты источников (obj:) проверяет уровень 2.
Запись одна — атом (спецификация objects-as-atoms): предложение с устаревшим target entity переводится в атом
(legacy_entities.as_atom_payload) со сведением deprecated_target (info: статус не меняет); ссылки ent: — постоянный псевдоним atm:.
Место замечания — метка записи (@имя, items[i], links[i]) и путь поля через «: »: «@a1: sources[0].selectors».

outside — пакет пришёл от программы через внешний вход (инструмент, HTTP, команда): судится ещё и то, как написана
запись (writing.py). tidy — у записи программы, и своей (Каталист), поправляется оформление текста (textform.py), до
суда. Человек, обмен, импорт, личная копия и карточка документа ни того ни другого не видят.
"""
from __future__ import annotations

import functools
import json
import re
import uuid
from collections import Counter
from collections.abc import Collection, Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field

from pydantic import ValidationError

from .. import (authorship, canon, cards, lang, legacy_entities, model_v1, packs, records, textform, verbatim,
               visibility)
from ..records import PREFIX, TARGET, RecordError, as_uuid, merged_into
from . import templates, units, writing
from .report import Report
from .templates import Rules
from .writing import LABEL_MAX

LEVEL = 1
MODELS = {"atom": model_v1.AtomPayload}
CODE_FIELD = {"atom": "kind"}       # схема понятий кода записи и столбец её таблицы
RETIRED = frozenset({"deprecated", "superseded"})
DISTINCT_REASON_MIN, DISTINCT_REASON_MAX = 20, 500    # знаков в причине «это другая вещь» (distinct_pair)
DISTINCT_REASON_WORDS = 4                               # причина — короткое предложение, а не слово (H3 рецензии)
# заглушки вместо причины: «different», «n/a», текст подсказки отказа и подобное
PLACEHOLDERS = re.compile(r"<[^>]*>|^\W*(different|another|other|not the same|distinct|n/?a|none|test|abc|xxx|"
                          r"другой|другая|другое|разные|не то же)\W*$", re.IGNORECASE)
REDIRECT = "merged_into"      # вид связи, который пишет только объединение записей (amemo/merges.py)
# величины и уточнения тела — у каждой проверяются жёсткие правила разд. 3.3
VALUES = {"atom": ("content.values[]", "content.values[].qualifiers[]", "qualifiers[]"), "link": ("qualifiers[]",)}
NAME = re.compile(r"@[a-z0-9_]+")
UUID7 = re.compile(canon.UUID7)
WHAT = {"atom": "an atom"}
# semantic relations between thoughts that a model may only propose for independent review (amemo/link_review.py)
REVIEWED_RELS = frozenset({"answers", "refines", "example_of", "depends_on", "contradicts", "see_also"})

# These shipped template versions have Russian-only messages and immutable pack digests.
_CORE_RULE_ENGLISH = {
    ("has_label@1.0.0", "summary_plain"): "A plain-language explanation is required.",
    ("has_source@1.1.0", "sources"): "The atom needs a source or a basis.",
    ("has_source@1.1.0", "sources[].selectors"): "Specify a location in the source, such as a page, clause or sheet.",
    ("note@1.0.0", "body"): "The note has no text.",
}
_console_messages: ContextVar[dict[int, str] | None] = ContextVar("amemo_console_rule_messages", default=None)


@contextmanager
def console_rule_messages() -> Iterator[dict[int, str]]:
    """Collect console text alongside the persisted report. The API returns its issues in the same order."""
    messages: dict[int, str] = {}
    token = _console_messages.set(messages)
    try:
        yield messages
    finally:
        _console_messages.reset(token)


@dataclass
class Prepared:
    label: str                     # @имя или items[i]
    target: str
    payload: dict                  # входное тело; уровень 2 заменит его разобранным
    record_id: uuid.UUID | None
    code: str | None               # kind
    status: str | None             # статус существующей записи при чтении (не под блокировкой)
    rules: Rules | None
    ok: bool                       # тело разобралось — дальше идти можно
    crystal: uuid.UUID | None = None
    restore_revision: int | None = None
    base_revision: int | None = None   # правка начата от этой ревизии (check.Proposal.base_revision)
    propose: dict | None = None        # предложение версии (check.Proposal.propose): ждёт решения при любой базе
    together: dict | None = None       # общий текст (check.Proposal.together): уходит в atom_revision.together
    basis_kept: bool = False           # основание — прежней ревизии, не программы (check.Proposal.basis_kept)
    # «это другая вещь» (check.Proposal.distinct_from): [{ref, reason}] — уровень 4 не считает эти записи дубликатами,
    # запись пачки сохраняет пары в distinct_pair (спецификация дубликатов)
    distinct_from: list[dict] = field(default_factory=list)
    distinct_ok: list[dict] = field(default_factory=list)   # те из них, что уровень 4 назвал той же вещью
    text_refs: records.TextRefs = field(default_factory=dict)   # новые ссылки на записи этой же пачки


@dataclass
class Batch:
    items: list[Prepared]
    links: list[dict]
    refs: dict[str, tuple[str, str | None]]      # @имя → (target, код)
    templates: tuple[str, ...]                   # все применённые code@version

    generations: dict = field(default_factory=dict)


@dataclass(frozen=True)
class _Node:
    """Конец ссылки: вид и код записи; тождество — номер записи пачки или id записи базы."""
    target: str
    code: str | None
    identity: tuple


@dataclass(frozen=True)
class _Slot:
    """Место правила поля: правило и его шаблон, метка записи, точный путь, значение, тип поля по схеме."""
    rule: dict
    origin: str | None
    label: str
    where: str
    value: object
    range: str | None


@dataclass
class _Link:
    where: str
    rel: str
    src: _Node
    dst: _Node
    symmetric: bool


def unknown_link(number: int) -> str:
    return f"No such record: link {number} in this text. Use amemo_search or leave plain words."


def _link_reader(conn, crystal=None, *, program=None):
    """У входов и шагов Каталиста предел чтения уже задан. При прямом вызове нужны права у владельца."""
    from .. import crystals, identity, rights, team
    from ..versions import store
    if team.initialised(conn):
        return visibility.using([crystals.main_id(conn)])
    allowed = visibility.current()
    if allowed is None:
        owner = identity.current()
        who = rights.program_of(program) if program is not None else rights.CATALYST
        allowed = rights.of(conn, owner, who).visible if owner else frozenset()
    if crystal is not None and store.is_cloud(conn, crystal):
        allowed = allowed.intersection([crystal])
    return visibility.using(allowed)


def visible_text_refs(conn, refs: Collection[str]) -> dict[str, uuid.UUID]:
    """Записи, которые можно открыть по этим адресам, без исключения для прежних ссылок в about."""
    ids = records.resolve_many(conn, sorted(refs))
    if not ids:
        return {}
    current = {rid for rid, in conn.execute(
        f"SELECT a.id FROM atom a JOIN {records.present_sql('a.id')} c ON true "
        f"WHERE a.id = ANY(%s::uuid[]) AND {visibility.sql('a')}", (list(ids.values()),))}
    return {ref: rid for ref, rid in ids.items() if rid in current}


def catalyst_text(conn, text: str, before: str = "", *, crystal=None) -> str:
    """В новом тексте Каталиста от ссылки, которую он не может открыть, остаются её слова. crystal — кристалл записи:
    в облачном откроется только то, что есть и там (_cloud_links)."""
    if "[[" not in text:
        return text
    # Правка подписи не меняет адрес ссылки, и цель может быть за пределами выбранных записей.
    kept = Counter(ref for _, _, _, ref, _ in textform.link_spans(before))
    added, targets = [], set()
    for start, end, _, ref, _ in textform.link_spans(text):
        if kept[ref]:
            kept[ref] -= 1
            continue
        added.append((start, end, ref))
        try:
            records.parse_ref(ref)
        except RecordError:
            continue
        targets.add(ref)
    if not added:
        return text
    with _link_reader(conn, crystal):
        visible = set(visible_text_refs(conn, targets))
    if crystal is not None:
        visible |= _cloud_links(conn, crystal, targets - visible, program=None, forwarding=True).keys()
    parts, last = [], 0
    for start, end, ref in added:
        if ref not in visible:
            parts.extend((text[last:start], textform.link_words(text[start:end])))
            last = end
    return "".join(parts) + text[last:]


def _cloud_links(conn, crystal, refs: set[str], *, program: str | None, forwarding=False) -> dict[str, str]:
    """Своя запись по UUID годится, если автору видны и она, и её версия в облачном кристалле."""
    from .. import sync_ids
    from ..versions import store
    if not refs or not store.is_cloud(conn, crystal):
        return {}
    with _link_reader(conn, program=program):
        named = {r: rid for r in refs if (rid := records.parse_ref(r)[1]) is not None}
        own = visible_text_refs(conn, named.keys())
        if forwarding:
            # Ids.body_out отправит именно написанный id, даже после объединения записей.
            own = {r: named[r] for r in own}
        held = sync_ids.held(conn, crystal, own.values(), outside=True)
        ids = sync_ids.Ids(conn, None, crystal)
        there = {ref: f"atm:{local}" for ref, rid in own.items()
                 if rid in held and (local := ids.record(held[rid])) is not None}
        with visibility.using([crystal]):
            visible = visible_text_refs(conn, set(there.values()))
    return {ref: addr for ref, addr in there.items() if addr in visible}


def forwarded_text_refs(conn, crystal, refs: set[str], agent: str) -> set[str]:
    """Адреса из текста программы, которые откроются в облачном кристалле после перевода id при отправке."""
    valid = set()
    for ref in refs:
        try:
            records.parse_ref(ref)
        except RecordError:
            continue
        valid.add(ref)
    with _link_reader(conn, crystal, program=agent):
        here = set(visible_text_refs(conn, valid))
    return here | _cloud_links(conn, crystal, valid - here, program=agent, forwarding=True).keys()


def check(conn, proposals: Sequence, links: Sequence[dict], report: Report, *, agent: str | None = None,
          redirects: bool = False, crystal=None, outside: bool = False, tidy: bool = False) -> Batch:
    """Уровень 1 над пачкой: замечания — в report, разобранная пачка — уровням 2–4. В базу ничего не пишет.

    proposals — check.Proposal (target, payload, record_id), links — тела связей LinkPayload. agent — кто пишет
    (model:…, person:…): от него зависят правила basis author и confidence; без agent они не применяются.
    outside — пакет программы с внешнего входа: судится и то, как написаны записи (writing.py). tidy — оформление
    её текста поправляет служба (textform.py)."""
    run = _Level1(conn, report, agent, crystal)
    program = not (agent or "").startswith("person:")
    run.outside, run.tidy = outside and program, tidy and program
    run.redirects = redirects             # подборка переносит объединения как есть (M5 рецензии)
    for i, proposal in enumerate(proposals):
        run.prepare(i, proposal)
    for item in run.items:
        if item.ok:
            run.select(item.crystal)
            run.check_item(item)
    planned = [run.check_link(i, payload) for i, payload in enumerate(links)]
    run.link_rules([link for link in planned if link is not None])
    refs = {name: (run.items[i].target, run.items[i].code) for name, i in run.names.items()}
    return Batch(items=run.items, links=list(links), refs=refs, templates=tuple(run.applied), generations=run.generations)


class _Level1:
    def __init__(self, conn, report: Report, agent: str | None = None, crystal=None):
        from ..ontology import registry
        self.conn, self.report, self.agent = conn, report, agent
        self.outside = self.tidy = False
        self.scoped = registry.available(conn)
        self.home = crystal
        if self.scoped and crystal is None:
            self.home = conn.execute("SELECT amemo_main_crystal()").fetchone()[0]
        self.contexts = {}
        self.generations = {}
        self.node_homes = {}
        self.items: list[Prepared] = []
        self.names: dict[str, int] = {}                     # @имя → номер записи пачки
        self.ids: dict[tuple[str, uuid.UUID], int] = {}     # (вид, id) правки → номер записи пачки
        self.found: dict[tuple, _Node | None] = {}            # ссылка на запись базы → её конец, на время пачки
        self.unresolved: set[str] = set()                   # места, где ссылка уже дала ref_unknown
        self.merged: dict[tuple[str, str], Rules] = {}
        self.applied: dict[str, None] = {}                  # code@version шаблонов записей и связей пачки по порядку
        # поля тела, через которые выражается вид связи: вид → поле (about, derived_from)
        self.select(self.home)

    def select(self, crystal):
        from ..ontology import registry
        home = crystal or self.home
        self.selected = home
        if home not in self.contexts:
            if self.scoped:
                state, bodies, rows = registry.definitions(self.conn, home)
                active = templates.normalize(bodies)
                self.generations[home] = state["generation"]
            else:
                active = templates.active(self.conn)
                rows = self.conn.execute("SELECT scheme,code,data,origin FROM concept").fetchall()
            vocab = {s: {} for s in ("kind", "selector_type", "rel", "property")}
            for s, c, data, _ in rows:
                if s in vocab:
                    vocab[s][c] = data
            families = {c: d.get("family") for c, d in vocab["kind"].items()}
            via = {r: d["via_field"] for r, d in vocab["rel"].items() if d.get("via_field")}
            self.contexts[home] = active, vocab, families, via, {}
        self.active, self.vocab, self.families, self.via, self.merged = self.contexts[home]

    def home_of(self, node):
        if node is None:
            return self.home
        if node.identity[0] == "item":
            return self.items[node.identity[1]].crystal
        return self.node_homes.get(node.identity, self.home)

    def add(self, severity: str, code: str, where: str, message: str, **details) -> None:
        self.report.add(LEVEL, severity, code, where, message, **details)

    def schema(self, where: str, loc: list, msg: str) -> None:
        self.add("violation", "schema", where, f"Does not match the schema: {msg}", loc=loc, msg=msg)

    def rules(self, target: str, code: str, *, applied: bool = True) -> Rules:
        if (target, code) not in self.merged:
            self.merged[(target, code)] = templates.rules_for(self.active, target, code, families=self.families)
        rules = self.merged[(target, code)]
        if applied:
            self.applied.update(dict.fromkeys(rules.templates))
        return rules

    # --- разбор и ссылки ---

    def prepare(self, i: int, proposal) -> None:
        target, payload = proposal.target, proposal.payload
        deprecated = target == "entity"
        if deprecated:                         # устаревший target: объект — атом вида семьи object (до 0.3.0)
            target, payload = "atom", legacy_entities.as_atom_payload(payload)
        ref = payload.get("ref") if isinstance(payload, dict) else None
        named = isinstance(ref, str) and NAME.fullmatch(ref) is not None
        label = ref if named and ref not in self.names else f"items[{i}]"
        item = Prepared(label, target, payload, None, None, None, None, False)
        self.items.append(item)
        if target not in MODELS:
            self.schema(f"{label}: target", [], f"unknown record target {target!r}: atom is required")
            return
        if deprecated:
            self.add("info", "deprecated_target", f"{label}: target",
                     "target entity is deprecated: an object is an atom of a preset kind (kind instead of "
                     "entity_class); the proposal was read as an atom", target="entity")
        if named:
            if ref in self.names:
                self.schema(f"{label}: ref", ["ref"],
                            f"{ref} is already in the batch: every record needs its own @name")
            else:
                self.names[ref] = i
        code = payload.get(CODE_FIELD[target]) if isinstance(payload, dict) else None
        item.code = code if isinstance(code, str) else None
        item.crystal = self.home
        if proposal.record_id is not None:
            self.existing(i, item, proposal.record_id)
            item.restore_revision = getattr(proposal, "restore_revision", None)
            item.base_revision = getattr(proposal, "base_revision", None)
            item.propose = getattr(proposal, "propose", None)
            item.together = getattr(proposal, "together", None)
            item.basis_kept = getattr(proposal, "basis_kept", False) or self.catalyst_keeps(item, payload)
        self.select(item.crystal)
        self.distinct(item, getattr(proposal, "distinct_from", None))
        item.ok = self.parse(MODELS[target], payload, label)
        if item.ok:
            item.rules = self.rules(target, item.code)

    def catalyst_keeps(self, item: Prepared, payload) -> bool:
        """Каталист участника меняет на сервере слово или вид записи, а её основание остаётся прежним: он его не
        ставил. В своём кристалле его правка этой проверки не проходит (enrichment)."""
        basis = payload.get("basis") if isinstance(payload, dict) else None
        if not (self.agent or "").startswith(authorship.KEEPER_THERE) or not isinstance(basis, str) \
                or item.record_id is None or type(item.base_revision) is not int:
            return False
        return self.conn.execute("SELECT 1 FROM atom_revision WHERE atom_id = %s AND n = %s AND payload->>'basis' = %s",
                                 (item.record_id, item.base_revision, basis)).fetchone() is not None

    def distinct(self, item: Prepared, declared) -> None:
        """Форма distinct_from: список {ref, reason}; reason — от DISTINCT_REASON_MIN до DISTINCT_REASON_MAX знаков.
        Существование ref проверяет уровень 4, когда ищет дубликаты."""
        if declared is None:
            return
        where = f"{item.label}: distinct_from"
        if item.record_id is not None:          # «это другая вещь» — только при создании записи (H3 рецензии)
            self.schema(where, ["distinct_from"], "distinct_from goes only with a new record, not with an edit")
            return
        if not isinstance(declared, list):
            self.schema(where, ["distinct_from"], "a list of {ref, reason} is required")
            return
        for j, entry in enumerate(declared):
            ref = entry.get("ref") if isinstance(entry, dict) else None
            reason = entry.get("reason") if isinstance(entry, dict) else None
            if not isinstance(entry, dict) or set(entry) - {"ref", "reason"} or not isinstance(ref, str) \
                    or not isinstance(reason, str) \
                    or not DISTINCT_REASON_MIN <= len(reason.strip()) <= DISTINCT_REASON_MAX \
                    or len(reason.split()) < DISTINCT_REASON_WORDS or PLACEHOLDERS.search(reason.strip()):
                self.schema(f"{where}[{j}]", ["distinct_from", j],
                            f"an object {{ref, reason}} is required: ref — atm:<UUID or key> or @name of this batch, "
                            f"reason — a sentence of {DISTINCT_REASON_WORDS} words or more ({DISTINCT_REASON_MIN} to "
                            f"{DISTINCT_REASON_MAX} characters) that says how the two things differ")
                continue
            item.distinct_from.append({"ref": ref, "reason": reason.strip()})

    def existing(self, i: int, item: Prepared, record_id) -> None:
        """Правка: запись должна быть в базе; статус выведенной из оборота записи правку запрещает."""
        try:
            item.record_id = as_uuid(record_id, "record_id")
        except RecordError as e:
            self.schema(f"{item.label}: record_id", ["record_id"], str(e))
            return
        t = item.target
        # облачный вызов: запись вне выдачи — «нет такой записи», как несуществующая (повтор ревью NEW-1)
        seen = visibility.sql(t) if t == "atom" else "TRUE"
        home_column = "crystal" if self.scoped else "NULL::uuid"
        row = self.conn.execute(f"SELECT status,{home_column} FROM {t} WHERE id = %s AND {seen}", (item.record_id,)).fetchone()
        if row is None:
            ref = f"{PREFIX[t]}:{item.record_id}"
            self.add("violation", "ref_unknown", f"{item.label}: record_id", f"{ref}: no such record", ref=ref)
            return
        item.status, item.crystal = row
        first = self.ids.get((t, item.record_id))
        if first is not None:                  # две ревизии одной записи в пачке: какая из них текущая — неясно
            self.schema(f"{item.label}: record_id", ["record_id"],
                        f"the record is already being revised in this batch: {self.items[first].label}")
            return
        self.ids[(t, item.record_id)] = i
        if item.status in RETIRED:
            into = merged_into(self.conn, item.record_id) if item.status == "superseded" else None
            if into is not None:               # объединённая запись: правка — у остающейся
                self.add("violation", "retired_record", item.label,
                         f"The record was merged into atm:{into}: read atm:{into} (amemo_get) and edit it instead",
                         status=item.status, merged_into=f"atm:{into}")
            else:
                self.add("violation", "retired_record", item.label,
                         f"The record is retired (status {item.status}): restore its status first",
                         status=item.status)

    def parse(self, model, payload, label: str) -> bool:
        try:
            text = json.dumps(payload, ensure_ascii=False, allow_nan=False)
        except (TypeError, ValueError) as e:
            self.schema(label, [], f"the payload is not JSON: {e}")
            return False
        try:
            model.model_validate_json(text, strict=True)
        except ValidationError as e:
            for err in e.errors():
                loc = _path(err["loc"])
                self.schema(f"{label}: {loc}" if loc else label, list(err["loc"]), err["msg"])
            return False
        return True

    def node(self, ref) -> _Node | None:
        """@имя пачки, ключ или UUID → конец ссылки; нет такой записи — None."""
        if not isinstance(ref, str):
            return None
        if ref.startswith("@"):
            i = self.names.get(ref)
            return None if i is None else _Node(self.items[i].target, self.items[i].code, ("item", i))
        key = (self.selected, ref)
        if key not in self.found:
            self.found[key] = self._lookup(ref)
        return self.found[key]

    def _lookup(self, ref: str) -> _Node | None:
        prefix, _, rest = ref.partition(":")
        if TARGET.get(prefix) is None:
            return None
        by_uuid = bool(UUID7.fullmatch(rest))
        by = "id" if by_uuid else "key"
        if by == "key" and self.scoped:
            try:
                _, resolved = records.resolve(self.conn, ref, self.selected)
            except RecordError:
                return None
            by, rest = "id", resolved
        home_column = "crystal" if self.scoped else "NULL::uuid"
        # A cloud edit can carry over an existing hidden UUID. Never resolve a
        # hidden label or use this exception to select the record being edited.
        seen = visibility.sql("atom", preserving=by_uuid)
        row = self.conn.execute(f"SELECT id,kind,{home_column} FROM atom WHERE {by}=%s AND {seen} "
                                "ORDER BY id LIMIT 1", (rest,)).fetchone()
        if row:
            self.node_homes[("db", "atom", row[0])] = row[2]
        return None if row is None else self._db_node("atom", row[0], row[1])

    def _db_node(self, target: str, record_id: uuid.UUID, code: str | None) -> _Node:
        """Запись базы, которую правит эта же пачка, — это запись пачки: её код — из нового тела."""
        i = self.ids.get((target, record_id))
        if i is not None:
            return _Node(target, self.items[i].code, ("item", i))
        return _Node(target, code, ("db", target, record_id))

    def resolve(self, ref: str, where: str, expected: str | None = None) -> _Node | None:
        """Конец ссылки или ref_unknown: записи нет или она другого вида, чем ждёт поле."""
        node = self.node(ref)
        if node is not None and (expected is None or node.target == expected):
            return node
        if node is not None:
            problem = f"this is {WHAT[node.target]}, but a reference to {WHAT[expected]} is needed here"
        elif ref.startswith("@"):
            problem = "the batch has no record with this ref"
        elif UUID7.fullmatch(ref.partition(":")[2]):
            problem = "no such record"
        else:
            problem = f"no record with the key {ref.partition(':')[2]}"
        self.add("violation", "ref_unknown", where, f"{ref}: {problem}", ref=ref)
        self.unresolved.add(where)
        return None

    # --- записи ---

    def check_item(self, item: Prepared) -> None:
        said = self.written(item) if self.outside or self.tidy else frozenset()
        body, label, target = item.payload, item.label, item.target
        scheme = CODE_FIELD[target]
        if item.code not in self.vocab[scheme]:
            self.add("violation", "unknown_code", f"{label}: {scheme}",
                     f"{scheme} {item.code!r}: the loaded packs have no such code", scheme=scheme, value=item.code)
        for where, selector in canon.values_at(body, "sources[].selectors[]"):
            self.selector_codes(label, where, selector)
        for path, prefixes in canon.ref_fields(target).items():
            if "obj" not in prefixes:
                for where, ref in canon.values_at(body, path):
                    self.resolve(ref, f"{label}: {where}", TARGET[prefixes[0]])
        self.field_rules(label, target, body, item.rules)
        self.hard_rules(label, target, body)
        self.label_length(label, body, said)
        self.basis_rules(label, body, kept=item.basis_kept)

    def written(self, item: Prepared) -> frozenset[tuple[str, str]]:
        """Как написана запись (writing.py): текст из description переезжает в body, оформление поправляется
        (textform.py), остальное — замечания. Правка судится по тому, что она меняет в ревизии, от которой начата
        (base_revision): на сервере команды текущая может быть уже другой — тогда правка станет расхождением. Ответ —
        (код, путь поля) сказанного, чтобы не повторять."""
        row = None
        if item.record_id is not None and item.base_revision is not None:
            row = self.conn.execute("SELECT id, payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                                    (item.record_id, item.base_revision)).fetchone()
        if item.record_id is not None and row is None:
            row = self.conn.execute("SELECT id, payload FROM atom_current WHERE atom_id = %s",
                                    (item.record_id,)).fetchone()
        before = row[1] if row else None
        fields = item.rules.fields
        card = cards.is_card(item.code, item.payload)
        judge = self.outside and not card
        moved = writing.to_body(item.payload, fields=fields, before=before) if judge else None
        if moved is not None:
            item.payload = moved
            self.add("info", "text_place", f"{item.label}: description",
                     "description was moved to body: all text of a record goes there.")
        if self.tidy and not card:
            exact = verbatim.overlay(self.conn, "atom", row[0], before) if row else None
            item.payload, tidied = textform.tidied(item.payload, exact)
            for path in tidied:
                self.add("info", "text_form", f"{item.label}: {path}",
                         "The layout was tidied: lists, spaces, minus signs. Start the next edit from amemo_get.")
        self.text_links(item, before)
        found = writing.judge(item.payload, families=self.families, fields=fields, before=before) if judge else []
        for f in found:
            self.add(f.severity, f.code, f"{item.label}: {f.path}", f.message, **f.details)
        return frozenset((f.code, f.path) for f in found)

    def text_links(self, item: Prepared, before: dict | None) -> None:
        """Только добавленные ссылки, в том числе в тексте карточки и у Каталиста."""
        kept = Counter((link.ref, link.words) for link in textform.links(before or {}))
        added = []
        for link in textform.links(item.payload):
            if kept[link.ref, link.words]:
                kept[link.ref, link.words] -= 1
                if link.ref not in self.names:      # старый сервер мог оставить ссылку на @имя как есть
                    continue
            added.append(link)
        if not added:
            return
        # Не preserving: разрешение сохранить старую ссылку в about не даёт права упомянуть её в новом тексте.
        with _link_reader(self.conn, item.crystal, program=self.agent or "") as allowed:
            targets = {}
            seen = set()
            for ref in {link.ref for link in added}:
                if ref.startswith("@"):
                    node = self.node(ref)
                    if node is None or node.target != "atom":
                        continue
                    other = self.items[node.identity[1]]
                    if not other.ok:                 # ошибка в самой записи уже отклоняет пачку
                        seen.add(ref)
                        continue
                    if other.crystal not in allowed or \
                            (other.payload.get("scope") or {}).get("visibility") == "private":
                        continue
                    if other.record_id is None:
                        if visibility.current_atoms() is None:
                            seen.add(ref)
                    else:
                        targets[ref] = f"atm:{other.record_id}"
                    continue
                try:
                    records.parse_ref(ref)
                except RecordError:
                    continue
                targets[ref] = ref
            visible = visible_text_refs(self.conn, set(targets.values()))
            seen.update(ref for ref, addr in targets.items() if addr in visible)
        others = {r for r in targets.keys() - seen if not r.startswith("@")}
        there = _cloud_links(self.conn, item.crystal, others, program=self.agent or "")
        for link in added:
            ref = link.ref
            if ref not in seen and ref not in there:
                where = f"{item.label}: {link.field}.{link.slot}"
                self.add("violation", "ref_unknown", where, unknown_link(link.number),
                         link=link.number, skill=writing.SKILL)
            elif ref.startswith("@") or ref in there:
                item.text_refs.setdefault((link.field, link.slot), []).append((link.at, ref, there.get(ref, ref)))

    def label_length(self, label: str, body: dict, said: Collection[tuple[str, str]] = ()) -> None:
        """Название — предмет записи, а не утверждение целиком: длиннее LABEL_MAX — замечание «сведения» (статус не
        меняет, в очередь не ставит), чтобы агент перенёс утверждение в текст; said — о чём уже сказано отказом."""
        names = body.get("label")
        for slot, text in (names.items() if isinstance(names, dict) else []):
            if ("label_long", f"label.{slot}") in said:
                continue
            if isinstance(text, str) and len(text) > LABEL_MAX:
                self.add("info", "label_long", f"{label}: label.{slot}",
                         f"the label is {len(text)} characters, more than {LABEL_MAX}: a label names the subject of "
                         "the record (what and from which document); the claim with its numbers and formulas goes "
                         "to the start of the body",
                         length=len(text), limit=LABEL_MAX)

    def selector_codes(self, label: str, where: str, selector) -> None:
        while isinstance(selector, dict):
            code = selector.get("type")
            if code not in self.vocab["selector_type"]:
                self.add("violation", "unknown_code", f"{label}: {where}.type",
                         f"selector type {code!r}: the loaded packs have no such code", scheme="selector_type",
                         value=code)
            selector, where = selector.get("refined_by"), f"{where}.refined_by"

    def field_rules(self, label: str, target: str, body: dict, rules: Rules) -> None:
        """Правила полей FieldRule — по каждому месту пути; важность — из правила, по умолчанию violation."""
        for path, rule in rules.fields.items():
            if rule.get("skip_if_set") and _is_set(body, rule["skip_if_set"]):
                continue
            range_ = _field(path, target).get("range")
            for where, value in _slots(body, path):
                slot = _Slot(rule, rules.field_origins.get(path), label, where, value, range_)
                if self._rule_required(slot):
                    continue                   # пустое поле: остальные виды правила нового о нём не скажут
                self._rule_min_count(slot)
                self._rule_selector_types(slot)
                self._rule_kinds(slot)
                self._rule_ucum(slot)

    def _rule_required(self, slot: _Slot) -> bool:
        if not slot.rule.get("required") or not _empty(slot.value, slot.range):
            return False
        self._broken(slot, slot.where, "required", f"The field {slot.where} is empty.")
        return True

    def _rule_min_count(self, slot: _Slot) -> None:
        n = slot.rule.get("min_count")
        if n is not None and _count(slot.value) < n:
            self._broken(slot, slot.where, "min_count", f"{slot.where} has fewer than {n} items.")

    def _rule_selector_types(self, slot: _Slot) -> None:
        types = slot.rule.get("selector_types")
        if not types:
            return
        for where, selectors in _selector_groups(slot.where, slot.value, slot.range):
            if not any(t in types for s in selectors for t in _chain(s)):
                self._broken(slot, where, "selector_types",
                             f"No place of type {', '.join(types)}: neither the selector nor its refined_by has one.")

    def _rule_kinds(self, slot: _Slot) -> None:
        """kinds — вид атома, на который ведёт ссылка (устаревшее entity_classes читается так же:
        templates.normalize)."""
        kinds = slot.rule.get("kinds") or slot.rule.get("entity_classes")
        if not kinds:
            return
        for where, ref in _each(slot.where, slot.value):
            if f"{slot.label}: {where}" in self.unresolved:
                continue                       # один дефект — одно замечание: ref_unknown уже есть
            node = self.node(ref)
            if node is not None and node.code not in kinds:
                self._broken(slot, where, "kinds",
                             f"{ref} is an atom of kind {node.code}, but one of {', '.join(kinds)} is needed.",
                             ref=ref)

    def _rule_ucum(self, slot: _Slot) -> None:
        if slot.rule.get("ucum") and slot.value is not None and not units.is_ucum(slot.value):
            self._broken(slot, slot.where, "ucum",
                         f"The unit {slot.value!r} is not a UCUM code (case-sensitive: kPa, mm, W/(m2.K), Cel, 1).",
                         unit=slot.value)

    def _broken(self, slot: _Slot, where: str, kind: str, default: str, **extra) -> None:
        """Замечание правила поля: код ucum у правила ucum, иначе template; текст — message правила или общий."""
        rule = slot.rule
        message = lang.pick(rule.get("message"), lang.current()) or default
        console = _console_messages.get()
        if console is not None and rule.get("message"):
            english = dict(lang.texts(rule["message"])).get("en") or _CORE_RULE_ENGLISH.get((slot.origin, rule["path"]))
            if not english:
                english = default if message == default else f"{default} Template {slot.origin}: {message}"
            if english != message:
                console[len(self.report.issues)] = english
        self.add(rule.get("severity") or "violation", "ucum" if kind == "ucum" else "template",
                 f"{slot.label}: {where}", message, template=slot.origin, path=rule["path"], rule=kind, **extra)

    def hard_rules(self, label: str, target: str, body: dict) -> None:
        """Что шаблоном не выразить: у значения или границы есть единица, границы по порядку, значение в границах;
        блок карточки (bib, bib_en, bib_by) — только у записи вида document (литература 4.1)."""
        if target != "link" and body.get("kind") != "document":
            for name in ("bib", "bib_en", "bib_by"):
                if name in body:
                    self.add("violation", "schema", f"{label}: {name}",
                             f"{name} belongs to a record of kind document only, not {body.get('kind')!r}.",
                             field=name, kind=body.get("kind"))
        # a date of a card from a program: CSL date-parts is a list of lists (programs-5), never [2019]
        if body.get("kind") == "document" and (self.agent or "").startswith("model:"):
            for name in ("bib", "bib_en"):
                block = body.get(name)
                for date_field in ("issued", "accessed", "submitted"):
                    date = block.get(date_field) if isinstance(block, dict) else None
                    parts = date.get("date-parts") if isinstance(date, dict) else None
                    if parts is not None and not (isinstance(parts, list) and parts and all(
                            isinstance(x, list) and x for x in parts)):
                        self.add("violation", "schema", f"{label}: {name}.{date_field}",
                                 f"{date_field}: date-parts is a list of lists, as {{\"date-parts\": [[2019, 5, 12]]}}.",
                                 field=f"{name}.{date_field}")
        for path in VALUES[target]:
            for where, v in canon.values_at(body, path):
                if not isinstance(v, dict):
                    continue
                amount, low, high = v.get("amount"), v.get("lower_bound"), v.get("upper_bound")
                if v.get("unit") is None and (amount, low, high) != (None, None, None):
                    self.add("violation", "unit_required", f"{label}: {where}.unit",
                             "There is a value or a bound but no unit; a dimensionless quantity has the unit 1.")
                bounds = {k: x for k, x in (("amount", amount), ("lower_bound", low), ("upper_bound", high))
                          if x is not None}
                if low is not None and high is not None and low > high:
                    self.add("violation", "bounds_order", f"{label}: {where}",
                             f"The lower bound {low} is greater than the upper bound {high}.", **bounds)
                elif amount is not None and (low is not None and amount < low or high is not None and amount > high):
                    self.add("violation", "bounds_order", f"{label}: {where}",
                             f"The value {amount} is outside the bounds: {_span(low, high)}.", **bounds)

    def basis_rules(self, label: str, body: dict, *, kept: bool = False) -> None:
        """Основание и уверенность (спецификация 3c, разд. 2.1–2.2): author — слово человека, confidence — оценка
        модели; умолчанию и допущению нужно правило методики в derived_from, чтобы было видно, откуда они.
        kept — основание перешло из прежней ревизии (карточка из записи человека): программа его не ставила."""
        basis = body.get("basis")
        model = self.agent is not None and self.agent.startswith("model:")
        person = self.agent is not None and self.agent.startswith("person:")
        if basis == "author" and model and not kept:
            self.add("violation", "basis_author_model", f"{label}: basis",
                     "Only a person (agent person:) can set basis author — the author's own statement.",
                     basis=basis, agent=self.agent)
        if basis in ("default", "assumed") and not body.get("derived_from"):
            # a program writes down a decision or a lesson of a talk: there is no rule to name, and a warning would
            # send every such record to the person
            talk = self.outside and self.families.get(body.get("kind")) == "work"
            self.add("info" if talk else "warning", "basis_without_rule", f"{label}: basis",
                     f"basis {basis} without derived_from: the rule of the method it rests on is not named.",
                     basis=basis)
        if body.get("confidence") is not None and person:
            self.add("violation", "confidence_person", f"{label}: confidence",
                     "Only a model fills confidence: a person's record does not have it.", agent=self.agent)

    # --- связи ---

    def check_link(self, i: int, payload) -> _Link | None:
        """Тело связи, вид, концы и пара их видов; связь, годная для правил шаблонов, — _Link."""
        from ..ontology.registry import same_relation
        self.select(self.home)
        label = f"links[{i}]"
        if not self.parse(model_v1.LinkPayload, payload, label):
            return None
        rel = payload["rel"]
        src = self.resolve(payload["src"], f"{label}: src")
        dst = self.resolve(payload["dst"], f"{label}: dst")
        self.select(self.home_of(dst))
        target_concept = self.vocab['rel'].get(rel)
        self.select(self.home_of(src))
        concept = self.vocab["rel"].get(rel)
        if src and dst and target_concept != concept and not same_relation(rel, concept, target_concept):
            self.add('violation', 'link_pair', label, 'The endpoint ontologies disagree on the relation.', rel=rel)
        if concept is None:
            self.add("violation", "unknown_code", f"{label}: rel",
                     f"link type {rel!r}: the loaded packs have no such code", scheme="rel", value=rel)
        elif concept.get("via_field"):
            self.add("violation", "link_not_allowed", f"{label}: rel",
                     f"The link {rel} is set by the atom field {concept['via_field']}, not by a separate link.",
                     rel=rel, via_field=concept["via_field"])
            concept = None
        elif rel == REDIRECT and not getattr(self, "redirects", False):
            self.add("violation", "link_not_allowed", f"{label}: rel",
                     f"The link {rel} is written only by merging two records, not by a batch.", rel=rel)
            concept = None
        self.field_rules(label, "link", payload, self.rules("link", rel))
        self.hard_rules(label, "link", payload)
        if concept is None or src is None or dst is None:
            return None
        pairs, pair = concept.get("pairs") or [], f"{src.target}>{dst.target}"
        if pair not in pairs:
            self.add("violation", "link_pair", label,
                     f"The link {rel}: {src.target} → {dst.target} is not allowed (allowed: {', '.join(pairs)}).",
                     rel=rel, pair=pair, pairs=pairs)
            return None
        if src.identity == dst.identity:
            self.add("violation", "link_pair", label, f"The link {rel}: a record cannot point to itself.",
                     rel=rel, pair=pair, pairs=pairs)
            return None
        if rel in REVIEWED_RELS and pair == "atom>atom" and self.agent is not None \
                and self.agent.startswith("model:"):
            # spec 2026-12-04-amemo-agent-linking-policy: a machine semantic edge between thoughts is published only
            # after an independent review of two exact revisions (amemo_link_propose), never directly by submit
            self.add("violation", "machine_link_requires_review", label,
                     f"A model does not write the link {rel} between atoms directly: propose it for independent "
                     f"review (amemo_link_propose) with a quote from each revision.", rel=rel, agent=self.agent)
            return None
        if self.outside:
            finding = writing.link_sort(rel, self.sort(src), self.sort(dst))
            if finding is not None:
                self.add(finding.severity, finding.code, label, finding.message, **finding.details)
        return _Link(label, rel, src, dst, bool(concept.get("symmetric")))

    def sort(self, node: _Node) -> str:
        """Сорт записи на конце связи (writing.sort_of) — по видам её кристалла."""
        self.select(self.home_of(node))
        return writing.sort_of(node.code, self.families.get(node.code))

    def node_rules(self, node: _Node) -> Rules | None:
        if node.identity[0] == "item":
            return self.items[node.identity[1]].rules
        self.select(self.home_of(node))
        return self.rules(node.target, node.code, applied=False)      # шаблон записи базы, не записи пачки

    def link_rules(self, links: list[_Link]) -> None:
        """Правила связей шаблонов: исходящие связи записей пачки, затем allowed, затем required."""
        outgoing = self._outgoing(links)
        self._check_allowed(links)
        self._check_required(outgoing)

    def _via_fields(self, item: Prepared) -> list[tuple[str, str, list]]:
        """Поля тела, через которые выражается вид связи: (вид связи, поле, ссылки)."""
        self.select(item.crystal)
        return [(rel, name, item.payload[name]) for rel, name in self.via.items() if item.payload.get(name)]

    def _outgoing(self, links: list[_Link]) -> dict[int, list[tuple[str, _Node]]]:
        """Исходящие связи записей пачки: номер записи → (вид, другой конец). Связи пачки (у симметричной — с обоих
        концов) и поля-связи тела; связи в базе добавляет _check_required."""
        out: dict[int, list[tuple[str, _Node]]] = {}
        for link in links:
            for own, other in _ends(link):
                if own.identity[0] == "item":
                    out.setdefault(own.identity[1], []).append((link.rel, other))
        for i, item in enumerate(self.items):
            if item.ok:
                for rel, _, refs in self._via_fields(item):
                    out.setdefault(i, []).extend((rel, node) for node in map(self.node, refs) if node is not None)
        return out

    def _check_allowed(self, links: list[_Link]) -> None:
        """allowed — по шаблону каждого исходящего конца связи пачки (и записи базы) и у полей-связей тела."""
        for link in links:
            for own, _ in _ends(link):
                rules = self.node_rules(own)
                if rules is not None and rules.allowed is not None and link.rel not in rules.allowed:
                    self._not_allowed(link.where, link.rel, own.code, rules)
        for item in self.items:
            if item.ok and item.rules.allowed is not None:
                for rel, name, _ in self._via_fields(item):
                    if rel not in item.rules.allowed:
                        self._not_allowed(f"{item.label}: {name}", rel, item.code, item.rules)

    def _check_required(self, outgoing: dict[int, list[tuple[str, _Node]]]) -> None:
        """required — среди исходящих связей пачки и действующих связей записи в базе."""
        for i, item in enumerate(self.items):
            if not item.ok or not item.rules.required_links:
                continue
            self.select(item.crystal)
            mine = outgoing.get(i, [])
            if item.status is not None:
                mine = mine + self.stored_links(item.target, item.record_id)
            for req in item.rules.required_links:
                if any(_satisfies(rel, node, req) for rel, node in mine):
                    continue
                kinds = req.get("to_kinds") or req.get("to_classes")
                message = f"No link {req['rel']}" + (f" to an atom of kind {', '.join(kinds)}" if kinds else "")
                self.add(req.get("severity") or "violation", "link_required", item.label, message + ".",
                         template=item.rules.link_origins.get(req["rel"]), rel=req["rel"],
                         **({"to_kinds": kinds} if kinds else {}))

    def _not_allowed(self, where: str, rel: str, code: str | None, rules: Rules) -> None:
        allowed = sorted(rules.allowed)
        self.add("violation", "link_not_allowed", where,
                 f"The template {code} does not allow the link {rel} (allowed: {', '.join(allowed) or 'none'}).",
                 rel=rel, allowed=allowed)

    def stored_links(self, target: str, record_id: uuid.UUID) -> list[tuple[str, _Node]]:
        """Действующие связи записи в базе: исходящие и симметричные входящие — (вид, другой конец)."""
        rows = self.conn.execute(
            "SELECT l.rel, l.dst_atom, a.kind FROM link l JOIN atom a ON a.id = l.dst_atom "
            "WHERE l.retired_at IS NULL AND l.src_atom = %(id)s "
            "UNION ALL SELECT l.rel, l.src_atom, a.kind FROM link l JOIN atom a ON a.id = l.src_atom "
            "WHERE l.retired_at IS NULL AND l.dst_atom = %(id)s AND l.rel=ANY(%(symmetric)s)",
            {"id": record_id, "symmetric": [code for code, rel in self.vocab["rel"].items() if rel.get("symmetric")]}).fetchall()
        return [(rel, self._db_node("atom", atom_id, kind)) for rel, atom_id, kind in rows]


def require_completion_links(conn, record_id):
    """Check a persisted draft after all links of its confirmation batch are visible."""
    from ..ontology import registry
    if not registry.available(conn):
        return
    row = conn.execute("SELECT a.crystal,a.kind,r.payload FROM atom a JOIN atom_current r ON r.atom_id=a.id "
                       "WHERE a.id=%s", (record_id,)).fetchone()
    if not row:
        return
    home, kind, body = row
    run = _Level1(conn, Report(), None, home)
    required = [req for req in run.rules("atom", kind).required_links
                if req.get("severity", "violation") == "violation"]
    if not required:
        return
    ends = run.stored_links("atom", record_id)
    for rel, path in run.via.items():
        for ref in body.get(path) or []:
            node = run.node(ref)
            if node:
                ends.append((rel, node))
    for req in required:
        if not any(_satisfies(rel, node, req) for rel, node in ends):
            raise RecordError(f"atm:{record_id}: required link {req['rel']} is missing")



def _path(loc) -> str:
    """loc ошибки Pydantic → путь поля: ("content", "values", 0, "unit") → content.values[0].unit."""
    out = ""
    for part in loc:
        out += f"[{part}]" if isinstance(part, int) else (f".{part}" if out else str(part))
    return out


@functools.cache
def _field(path: str, target: str) -> dict:
    """Описание последнего поля пути правила в схеме LinkML (range, multivalued)."""
    try:
        return packs.check_path(path, target)
    except packs.PackError:                     # пути шаблонов проверены при загрузке пакетов
        return {}


def _is_set(body: dict, path: str) -> bool:
    """Поле по пути (через точку, без []) есть и непусто — условие skip_if_set."""
    node = body
    for part in path.split("."):
        if not isinstance(node, dict) or part not in node:
            return False
        node = node[part]
    return node not in (None, "", [], {})


def _slots(body: dict, path: str) -> Iterator[tuple[str, object]]:
    """Места, где правило поля ждёт значение: (точный путь, значение или None).

    [] у промежуточного поля — каждый элемент списка; пустой список мест не даёт. Нет объекта на пути без [] —
    место есть, значения нет: required у content.values срабатывает и у атома без content.
    canon.values_at отдаёт только то, что есть, поэтому место отсутствующего поля строится здесь."""
    head, sep, rest = path.rpartition("[].")
    parents = canon.values_at(body, f"{head}[]") if sep else [("", body)]
    for where, node in parents:
        found = list(canon.values_at(node, rest)) if isinstance(node, dict) else []
        yield (f"{where}.{rest}" if where else rest), (found[0][1] if found else None)


def _empty(value, range_: str | None) -> bool:
    """Пусто для required: список без элементов, LangString без непустого слота, объект без непустых полей, строка
    из пробелов."""
    if value is None:
        return True
    if isinstance(value, str):
        return not value.strip()
    if isinstance(value, list):
        return not value
    if isinstance(value, dict):
        if range_ == "LangString":
            return not lang.texts(value)
        return all(_empty(v, None) for v in value.values())
    return False


def _count(value) -> int:
    return len(value) if isinstance(value, list) else 0 if value is None else 1


def _each(where: str, value) -> list[tuple[str, object]]:
    if isinstance(value, list):
        return [(f"{where}[{j}]", v) for j, v in enumerate(value)]
    return [] if value is None else [(where, value)]


def _selector_groups(where: str, value, range_: str | None) -> list[tuple[str, list]]:
    """Селекторы, среди которых ищется нужный вид: путь ведёт на список селекторов или на источник (список
    источников) — тогда у каждого источника свои."""
    if range_ == "Source":
        sources = [s for s in _each(where, value) if isinstance(s[1], dict)]
        return [(at, s.get("selectors") or []) for at, s in sources]
    return [(where, value if isinstance(value, list) else [])]


def _chain(selector) -> Iterator[str]:
    """Виды селектора и его уточнений refined_by."""
    while isinstance(selector, dict):
        yield selector.get("type")
        selector = selector.get("refined_by")


def _ends(link: _Link) -> list[tuple[_Node, _Node]]:
    """(свой конец, другой конец) — у симметричной связи оба направления."""
    return [(link.src, link.dst)] + ([(link.dst, link.src)] if link.symmetric else [])


def _satisfies(rel: str, node: _Node, req: dict) -> bool:
    kinds = req.get("to_kinds") or req.get("to_classes")
    return rel == req["rel"] and (not kinds or node.code in kinds)


def _span(low, high) -> str:
    parts = (f"from {low}" if low is not None else "", f"to {high}" if high is not None else "")
    return " ".join(part for part in parts if part)
