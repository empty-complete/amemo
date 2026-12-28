"""Автопроверка записей перед записью в базу: уровни 1–4 (схема и шаблон, привязка к источнику, здравый смысл,
дубли), отчёт, действующие шаблоны, числа и единицы.

submit — единая точка записи знаний: уровни 1–4, затем одна транзакция записи. Отчёт (changeset.check_report)
пишется до ревизий и содержит только план: уровни, замечания, ослабления, шаблоны, плановый статус и риск записей.
Статус существующей записи ставится после records.commit и только у созданной ревизии: commit меняет статус раньше,
чем узнаёт, что тело не изменилось. Пункты очереди — в review_item и в ответе, не в отчёте.

needs_review — только запись, о которой есть вопрос человеку: противоречие, отклонение от его записи, «всегда» его
собственного шаблона. Замечание проверки (и к письму записи тоже) и остальной риск вопросом не бывают: запись —
черновик, её пункт ждёт, пока Каталист сравнит её с источником (review.lane_sql).

Новые записи человека (агент person:, спецификация 3c, разд. 5): уровни 1–4 те же, но статус — verified без риска шаблонов
и без пунктов очереди, кроме source_changed (ссылка на не последнюю версию файла); правка моделью записи, текущую
ревизию которой записал человек, ждёт его решения (pending). Правка человеком записи, текущую ревизию которой
записала модель, статус не меняет (решение 11.11.2026): мелкая правка не подтверждает содержание — подтверждают
проверкой. При изменении цитируемого источника запись становится черновиком для повторной сверки.

Дубликаты (спецификация 2026-12-15-amemo-duplicates-design): уровень 4 первым каналом ищет действующую запись того же
вида и кристалла с тем же названием (same_thing). same_thing="refuse" — новая запись отклоняется (так пишет агент-модель
через api.submit), и ищут её тогда во всех своих кристаллах, которые агент видит; "warn" — только замечание: пару
повторов ставит поиск Каталиста (duplicates.scan), а на сервере команды, где его нет, — пункт duplicate вместо warning
у записи модели. Запись человека не отклоняется никогда.
Объявленные distinct_from пары пишутся в distinct_pair в транзакции записи.

Устройство и правила — docs/superpowers/specs/2026-11-05-amemo-subproject-3-autocheck-design.md.
"""
from __future__ import annotations

import logging
import unicodedata
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

import psycopg

from .. import authorship, cards, objects, page_text, records, review, team_kinds, verbatim
from ..cite import citekeys
from ..ids import uuid7
from ..ocfl_store import ObjectStore
from . import level1, level2, level3, level4, numbers
from .level1 import Batch, Prepared
from .level2 import SourceCheck
from .report import Report

log = logging.getLogger(__name__)


@dataclass
class Proposal:
    """Предложенная ревизия: новая запись, если record_id нет, иначе новая ревизия существующей.
    Статус агент не предлагает: его ставит автопроверка. base_revision — номер ревизии, от которой начата правка:
    если текущая ревизия записи к моменту записи уже другая, пакет отклоняется (revision_stale), а не перезаписывает
    чужую правку молча. target entity — устаревшее имя атома вида семьи object (до 0.3.0): уровень 1 переводит его в
    атом со сведением deprecated_target."""
    target: Literal["atom", "entity"]
    payload: dict
    record_id: uuid.UUID | str | None = None
    base_revision: int | None = None
    # «это другая вещь» (спецификация дубликатов): [{ref, reason}] — эти записи не дубликаты новой; пары пишутся в
    # distinct_pair вместе с записью, причина — и в отчёт пакета
    distinct_from: list[dict] | None = None
    restore_revision: int | None = None
    # предложение версии (спецификация версий записи, «Ветки на сервере»): ревизия ждёт решения участника при любой
    # базе, даже текущей. {"base": id ревизии сервера, от которой начата версия, "person": uid, "device": id токена,
    # "device_name": имя устройства} — ветка подписана автором и устройством (_proposal)
    propose: dict | None = None
    # a shared text (spec «Сейчас», «Запись общего текста»): {room, version, with, more} for atom_revision.together;
    # set only by the team server from its own room (http_live.save), never read from a request
    together: dict | None = None
    # the basis comes from the current revision, not from the program (_card_patches: a card made of a record of the
    # person keeps «author»); set only there, never read from a request
    basis_kept: bool = False


PROPOSALS_MAX = 20            # ждущих версий одного участника у одной записи (на всех его устройствах)


@dataclass
class Submitted:
    """Ответ записи (разд. 2.3): что сделано и что только поставлено в очередь — «в очереди» не значит «сделано»."""
    state: str                         # approved или rejected
    changeset_id: uuid.UUID
    # отчёт amem.check/1, как он записан в changeset.check_report: план до записи (planned_status, risk);
    # итоговый статус — в records: при created = false он остаётся прежним и с планом расходится
    report: dict
    # label, target, record_id, revision_id, created, status, review_state
    records: list[dict] = field(default_factory=list)
    queued: list[dict] = field(default_factory=list)     # id, reason, label, record_id
    levels: dict[str, str] = field(default_factory=dict)  # «1»–«4» из отчёта и «5»: queued, not_applicable, skipped
    complete: bool = True              # в очереди ничего не появилось


RETIRED = frozenset({"deprecated", "superseded"})
LOW_CONFIDENCE = 0.8          # confidence ниже — риск low_confidence, если шаблон его включает
CANDIDATE_CODES = ("conflict", "duplicate", "related", "same_thing")    # кандидаты уровней 3 и 4 — в details пункта


@dataclass
class _Plan:
    """Плановое решение по записи пачки: риск — до транзакции, статус — по статусу, перечитанному под блокировкой."""
    item: Prepared
    risk: list[str]
    warned: bool
    question: bool = False             # спрашивают человека: противоречие, отклонение от его записи, его «всегда»
    status: str | None = None          # итоговый статус записи; у правки проверенной — прежний verified
    pending: bool = False              # правка проверенной: ревизия ждёт решения человека
    person: bool = False               # пишет человек (person:): verified без риска и очереди
    kept: bool = False                 # человек правит запись модели: статус прежний, пункт — по нему
    owner: str | None = None           # агент текущей ревизии существующей записи — читается под блокировкой
    diverged: tuple[int, int] | None = None   # расхождение: (база правки, текущая ревизия) — правка ждёт решения
    branch: dict | None = None         # предложение версии: details пункта (база и текущая ревизия по id, ветка)
    replaces: list = field(default_factory=list)   # открытые пункты прежнего предложения той же ветки
    same: uuid.UUID | None = None      # предложение равно основной версии: новой ревизии нет, ответ «уже есть»
    before: str | None = None          # статус записи до пачки (под блокировкой); у новой — None
    person_status: str = "verified"    # статус новой записи человека (check.submit person_status)
    card: bool = False                 # карточка документа (cards.is_card): без очереди, auto_verified
    was_card: bool = False             # текущая ревизия существующей записи уже карточка (читается под блокировкой)


class CheckError(ValueError):
    """Неверный вызов submit — до любой записи: пустая пачка, соединение без autocommit, задачи (activity) нет.
    Ошибки данных агента — не исключения, а замечания отчёта."""


class _Stale(Exception):
    """Текущая ревизия записи уже не та, от которой начата правка (base_revision): транзакция откатывается."""

    def __init__(self, item: Prepared, base: int, current: int | None):
        super().__init__(item.label)
        self.item, self.base, self.current = item, base, current


class _NoBase(Exception):
    """Сервер команды: правка без base_revision — неизвестно, от какой ревизии она начата (последняя правка не
    побеждает молча: спецификация синхронизации, «Расхождение»)."""

    def __init__(self, item: Prepared):
        super().__init__(item.label)
        self.item = item


class _BadProposal(Exception):
    """Предложение версии нельзя принять: code — base_unknown (базы нет среди ревизий записи), person_only
    (предлагает только человек), too_many_versions (PROPOSALS_MAX ждущих версий участника у записи)."""

    def __init__(self, item: Prepared, code: str, message: str):
        super().__init__(item.label)
        self.item, self.code, self.message = item, code, message


class _Retired(Exception):
    """Запись вывели из оборота между уровнями проверки и блокировкой: правка невозможна, транзакция откатывается."""

    def __init__(self, item: Prepared, status: str):
        super().__init__(item.label)
        self.item, self.status = item, status


def submit(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, proposals: Sequence[Proposal],
           links: Sequence[dict] = (), *, agent: str, received: bool = False, **kwargs) -> Submitted:
    """Проверить и записать пакет (_submit). Карточку от программы (литература 5.4, 11.1, lit-16) служба применяет
    заплаткой по полям: поле вне заплатки не меняется (П5.5); поле человека и любое поле проверенной карточки программа
    не меняет — отличие уходит человеку предложением, а в отчёте стоит card_field_owned (П11.4). Предложения пишутся,
    когда пакет записан или когда его единственная ошибка — card_field_owned."""
    owned: list[_Owned] = []
    if not received and not _is_person(agent):
        proposals = _card_patches(conn, proposals, owned, pin=kwargs.get("on_stale", "reject") == "reject")
    result = _submit(conn, store, docs, proposals, links, agent=agent, received=received, owned=owned, **kwargs)
    violations = {i["code"] for i in result.report.get("issues", []) if i["severity"] == "violation"}
    if owned and (result.state == "approved" or violations == {"card_field_owned"}):
        from .. import card_proposals
        for one in owned:
            card_proposals.offer(conn, one.record_id, one.offers, "agent")
    return result


@dataclass
class _Owned:
    """Поля карточки, которые программа не меняет: label записи пакета, id карточки, предложения и «больше ничего»."""
    label: str
    record_id: uuid.UUID
    offers: dict
    only: bool
    kept: tuple = ()        # keys outside bib the program may not change (programs-2): named, never proposed


def _card_patches(conn, proposals: Sequence[Proposal], owned: list, *, pin: bool = True) -> list:
    """Тело карточки от программы: правка существующей карточки — её прежнее тело и заплатка cards.patch (происхождение
    agent); новая карточка — как пришла. label ставит служба (cards.label); bib_by из тела не берётся."""
    from dataclasses import replace
    out = []
    for i, p in enumerate(proposals):
        payload = p.payload if isinstance(getattr(p, "payload", None), dict) else None
        if payload is None:
            out.append(p)
            continue
        # the old record first: an edit of a card is a patch also when it carries no bib (programs-1)
        old, status, record_id, n = None, None, None, None
        if p.record_id is not None:
            try:
                record_id = uuid.UUID(str(p.record_id).removeprefix("atm:"))
            except ValueError:
                record_id = None
            if record_id is not None:
                row = conn.execute("SELECT r.payload, a.status, r.n FROM atom a JOIN atom_current r "
                                   "ON r.atom_id = a.id WHERE a.id = %s", (record_id,)).fetchone()
                if row is not None and cards.is_card("document", row[0]):
                    old, status, n = row
                elif row is not None and isinstance(payload.get("bib"), dict):
                    # a record that is no card yet becomes one (programs-0): the body is a patch over the old one,
                    # nothing of it is removed or replaced; the edit waits for the person when they wrote or checked
                    # the record (_decide)
                    was = {k: v for k, v in row[0].items() if k != "bib_by"}
                    body = {**was, **{k: v for k, v in payload.items() if k != "bib_by"
                                      and (k in ("kind", "bib") or was.get(k) in (None, "", [], {}))}}
                    if pin and p.base_revision is None:
                        p = replace(p, base_revision=row[2])
                    if not isinstance(body.get("label"), dict) or not body["label"]:
                        name = cards.label(body["bib"], body.get("bib_en"), cards.own_file(conn, body))
                        if name:
                            body["label"] = name
                    out.append(replace(p, payload=body, basis_kept=was.get("basis") not in (None, "")))
                    continue
        if old is None and not isinstance(payload.get("bib"), dict):
            out.append(p)
            continue
        body = {k: v for k, v in payload.items() if k != "bib_by"}
        if old is not None:
            verified = status == "verified"
            changes = body["bib"] if isinstance(body.get("bib"), dict) else {}
            bib, _, offers = cards.patch(old["bib"], old.get("bib_by") or {}, changes, "agent", verified=verified)
            # keys outside bib (programs-2): nothing of a checked card; on a draft only an empty key, and in bib_en
            # only a missing subfield
            before = {k: v for k, v in old.items() if k != "bib_by"}
            rest, kept = {}, []
            for key, value in body.items():
                if key in ("bib", "label") or before.get(key) == value:
                    continue
                was = before.get(key)
                if key == "bib_en" and isinstance(value, dict) and isinstance(was, dict) and not verified:
                    merged = {**value, **was}
                    if any(was.get(k) not in (None, "", [], {}) and was.get(k) != v for k, v in value.items()):
                        kept.append(key)
                    if merged != was:
                        rest[key] = merged
                elif verified or was not in (None, "", [], {}):
                    kept.append(key)
                else:
                    rest[key] = value
            body = {**before, **rest, "bib": bib}
            p = replace(p, basis_kept=before.get("basis") not in (None, ""))
            # the body is built from this revision: a newer one (the person's save meanwhile) refuses as stale
            # (programs-4); not where a stale edit diverges instead (on_stale other than reject)
            if pin and p.base_revision is None:
                p = replace(p, base_revision=n)
            if offers or kept:
                label = payload.get("ref") if isinstance(payload.get("ref"), str) else f"items[{i}]"
                owned.append(_Owned(label, record_id, offers, body == before, tuple(kept)))
        if not isinstance(body.get("label"), dict) or not body["label"]:
            name = cards.label(body["bib"], body.get("bib_en"), cards.own_file(conn, body))
            if name:
                body["label"] = name
        out.append(replace(p, payload=body))
    return out


def _submit(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, proposals: Sequence[Proposal],
           links: Sequence[dict] = (), *, agent: str, activity: uuid.UUID | None = None, reason: str | None = None,
           provider=None, on_semantic_error: str = "raise", crystal: uuid.UUID | None = None,
           on_stale: str = "reject", same_thing: str = "warn", person_status: str = "verified",
           quotes: str = "strict", received: bool = False, origins: dict[str, str] | None = None,
           card_origin: str | None = None, owned: Sequence = (), meet: bool = True,
           outside: bool = False, tidy: bool = False) -> Submitted:
    """Проверить пакет уровнями 1–4 и записать его со статусами, итогами сверки и пунктами очереди (разд. 1.1).

    Ошибка (violation) любого уровня — пакет отклонён целиком (records.reject), записей нет. Ошибки окружения
    (StoreError, сбой базы, EmbeddingError явного провайдера) уходят вызывающему: пакета в базе нет; при
    on_semantic_error="skip" отказ провайдера только ослабляет уровень 4 (degraded отчёта). docs None — папка
    документов не настроена: источник с path получает source_unresolved. Неверный вызов — CheckError до любой
    записи. crystal — кристалл новых записей пакета (records.commit), None — основной.

    on_stale — что делать с правкой от устаревшей ревизии (base_revision не текущая): reject — отклонить пакет
    (revision_stale, как всегда в своём amemo); diverge — на сервере команды (спецификация синхронизации,
    «Расхождение»): правка сохраняется ревизией, ждущей решения, с пунктом очереди divergence, статус записи и её
    текущая ревизия не меняются. Ничей текст не теряется: решает любой участник (review._apply).

    person_status — статус новой записи человека: verified, а у личной копии непроверенной записи облачного
    кристалла — needs_review сразу при записи (M18). quotes — soft: несовпадение цитаты с текстом файла — только
    предупреждение (личная копия: цитату уже сверил сервер, а на этом устройстве, например, нет распознавания, M19).

    received — тело получено (обмен, пересланная правка; правило 6 литературы): edition, печатная страница, название
    и происхождение карточки не дописываются — хэш полученного тела не меняется.

    origins — происхождение изменённых полей bib, которое ставит сама служба, а не тот, кто пишет (lit-15): шаг 0
    из файла — file, «Принять» без правки — происхождение предложения. Поле вне словаря — того, кто пишет. Из тела
    запроса происхождение не берётся никогда.

    card_origin — происхождение полей карточки, которую человек пишет нажатием из другой программы (zotero — «Прочитать»
    в разделе Zotero, lit-34a): новое и изменённое поле получает его, а не имя нажавшего. Только у записи человека.

    outside — пакет пришёл через внешний вход (инструмент агента, HTTP, команда), а не от самой службы: у программы
    судится и то, как написаны записи (writing.py). Ставит вход, по имени агента это не угадывается; человека и
    полученное обменом (received) не касается. tidy — у программы, и у своей (Каталист), поправляется оформление
    текста (textform.py); человека и полученного не касается тоже."""
    if card_origin is not None and (not _is_person(agent) or cards.rank(card_origin) != 1):
        raise CheckError(f"card_origin {card_origin!r}: a trusted machine origin of a person's press")
    if on_stale not in ("reject", "diverge"):
        raise CheckError(f"on_stale {on_stale!r}: reject or diverge")
    if person_status not in ("verified", "needs_review") or quotes not in ("strict", "soft"):
        raise CheckError(f"person_status {person_status!r}, quotes {quotes!r}")
    _check_call(conn, proposals, links, activity)
    level4.check_semantic_error(on_semantic_error)       # и у пакета, который до уровня 4 не дойдёт
    report = Report()
    levels = {"1": "done", "2": "done", "3": "skipped", "4": "skipped"}
    batch = level1.check(conn, proposals, links, report, agent=agent, crystal=crystal,
                         outside=outside and not received, tidy=tidy and not received)
    for one in owned:
        report.add(1, "violation" if one.only else "warning", "card_field_owned", one.label,
                   "These fields of the card were entered by a person or the card is checked: the values are kept as a "
                   "proposal for the person, the fields are not changed", fields=sorted([*one.offers, *one.kept]))
    # виды кристалла: разрешённые и личные (план 2026-12-14-amemo-team-work, решения c и d) — тот же отказ на сервере
    # и на устройстве без сети
    team_kinds.check(conn, batch, report, crystal=crystal, agent=agent)
    checks = level2.check(conn, store, docs, batch, report, agent=agent, soft_quotes=quotes == "soft",
                          received=received)
    if report.has_violations():
        return _reject(conn, report, batch, levels, degraded=[], agent=agent, activity=activity, reason=reason)
    conflicts = level3.check(conn, batch, report)
    person = _is_person(agent)
    degraded = level4.check(conn, batch, report, provider=provider, on_semantic_error=on_semantic_error,
                            same_thing="warn" if person else same_thing, crystal=crystal)
    levels["3"] = levels["4"] = "done"
    if report.has_violations():                 # та же вещь уже есть (same_thing): записи нет
        return _reject(conn, report, batch, levels, degraded=degraded, agent=agent, activity=activity, reason=reason)
    departs = set() if person else team_kinds.departures(conn, batch)
    plans = [_risk(item, report, conflicts, departs, person=person) for item in batch.items]
    for plan in plans:
        plan.person_status = person_status
    try:
        with conn.transaction():
            from ..ontology import registry
            for home, generation in sorted(batch.generations.items(), key=lambda pair: str(pair[0])):
                # a new name or a starting text of a kind, saved meanwhile, is no other rule
                if not registry.covers_since(conn, home, generation):
                    report.add(1, 'violation', 'schema', 'crystal', 'Ontology changed during validation.')
                    return _reject(conn, report, batch, levels, degraded=degraded, agent=agent, activity=activity, reason=reason)
            written = _write(conn, batch, plans, checks, report, levels, degraded, agent=agent, activity=activity,
                             reason=reason, crystal=crystal, on_stale=on_stale, received=received, origins=origins,
                             card_origin=card_origin)
        # meet=False: the caller lets the cards meet itself, after it wrote what the meeting must see (Zotero keys)
        if not received and meet and written.state == "approved":
            _meet_cards(conn, batch, written, agent=agent)
        return written
    except _Stale as e:
        report.add(1, "violation", "revision_stale", e.item.label,
                   f"The record changed after revision {e.base}: the current revision is {e.current} — read it again "
                   "(amemo_get) and repeat the edit on it", base_revision=e.base, current_revision=e.current)
    except _NoBase as e:
        report.add(1, "violation", "base_revision_required", e.item.label,
                   "On a team server an edit names the revision it starts from: base_revision (the n from "
                   "amemo_get or the record view)")
    except _BadProposal as e:
        report.add(1, "violation", e.code, e.item.label, e.message)
    except _Retired as e:
        report.add(1, "violation", "retired_record", e.item.label,
                   f"The record was retired (status {e.status}) during the check: restore its status first",
                   status=e.status)
    except records.PersonalFile as e:
        # one short line for a person; the agent's way out (cite by path) stays in the details
        report.add(1, "violation", "personal_file", _where(str(e), batch), "The file is not in this crystal.",
                   error=str(e))
    except records.RecordError as e:
        report.add(1, "violation", "record_error", _where(str(e), batch), f"The batch is not written: {e}",
                   error=str(e))
    return _reject(conn, report, batch, levels, degraded=degraded, agent=agent, activity=activity, reason=reason)


def _meet_cards(conn, batch: Batch, written: Submitted, *, agent: str) -> None:
    """Записанная карточка встречает другие по своим ключам (литература 5.8, lit-21): одна работа объединяется без
    вопроса или становится парой. Сбой встречи записи не отменяет: карточка уже записана."""
    from .. import card_pairs
    ids = [r.get("record_id") for item, r in zip(batch.items, written.records)
           if cards.is_card(item.payload.get("kind") if isinstance(item.payload, dict) else None, item.payload)]
    for atom_id in ids:
        if atom_id is None:
            continue
        try:
            card_pairs.meet(conn, atom_id, agent=agent)
        except Exception:                         # noqa: BLE001 — встреча не валит запись
            log.warning("a card did not meet the others", exc_info=True)


def _card_body(conn, plan: _Plan, agent: str, origins: dict[str, str] | None = None,
               reserved: set[str] | None = None) -> None:
    """Тело карточки, где начинается ревизия (4.6): bib_by пишет служба — изменённое поле человека, прежнее со своим
    происхождением; label ставит правило cards.label, а имя, набранное человеком, сперва уходит в title
    (cards.titled); метку — citekeys.fill."""
    payload = dict(plan.item.payload)
    old = None
    if plan.item.restore_revision is not None:
        # an earlier revision comes back exactly as it was (records.commit): with its own origins, name and cite key
        row = conn.execute("SELECT payload->'bib_by' FROM atom_revision WHERE atom_id = %s AND n = %s",
                           (plan.item.record_id, plan.item.restore_revision)).fetchone()
        payload.pop("bib_by", None)
        plan.item.payload = {**payload, **({"bib_by": row[0]} if row and row[0] is not None else {})}
        return
    if plan.item.record_id is not None:
        # a person's stale edit is read against the text it began from: a field its author never touched keeps its
        # origin. A program's is a patch over the text of now, whatever its base (_card_patches): read against that one
        row = conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                           (plan.item.record_id, plan.diverged[0])).fetchone() \
            if plan.diverged and plan.person else None
        row = row or conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                  (plan.item.record_id,)).fetchone()
        old = row[0] if row else None
    old = old if isinstance(old, dict) else {}
    old_bib = old.get("bib") if isinstance(old.get("bib"), dict) else None
    if plan.person:
        payload = cards.titled(payload, old)
    payload["bib_by"] = cards.written_by(old_bib, old.get("bib_by"), payload["bib"], agent)
    for name, origin in (origins or {}).items():
        if name in payload["bib_by"] and (old_bib or {}).get(name) != payload["bib"].get(name):
            payload["bib_by"][name] = origin
    # метка ставится один раз (8.3): прежняя остаётся, новая — без происхождения, её сделала служба
    given = payload["bib"].get("citation-key")
    payload["bib"] = citekeys.fill(conn, payload["bib"], old_bib, plan.item.record_id, reserved)
    kept = payload["bib"]["citation-key"]
    if reserved is not None:
        reserved.add(kept)
    same = (old_bib or {}).get("citation-key") == kept
    if kept != given or same:
        # nobody wrote it in this revision: a key amemo made does not become the person's by the next patch of a machine
        payload["bib_by"].pop("citation-key", None)
        if same and (old.get("bib_by") or {}).get("citation-key"):
            payload["bib_by"]["citation-key"] = old["bib_by"]["citation-key"]
    plan.item.payload = cards.named(payload, old, cards.own_file(conn, payload))


def _card_label_note(conn, plan: _Plan, report: Report) -> None:
    """Полученная карточка с названием не по правилу (литература П4.7): замечание info, тело не меняется (правило 6)."""
    payload = plan.item.payload
    name = cards.label(payload["bib"], payload.get("bib_en"), cards.own_file(conn, payload))
    if name and payload.get("label") != name:
        report.add(1, "info", "card_label_differs", plan.item.label,
                   f"the label of this document card differs from its rule ({next(iter(name.values()))!r}); the "
                   "received body is kept as it came")


def _check_call(conn, proposals: Sequence, links: Sequence, activity) -> None:
    """Проверки вызова — те, что records.commit иначе дал бы поздним отказом без метки записи."""
    if not conn.autocommit:
        raise CheckError("submit: a connection with autocommit=True is required (db.connect): "
                         "otherwise the write is not committed")
    if not proposals and not links:
        raise CheckError("submit: the batch is empty — no records and no links")
    if activity is not None and conn.execute("SELECT 1 FROM activity WHERE id = %s", (activity,)).fetchone() is None:
        raise CheckError(f"submit: no such activity {activity}")


def _where(message: str, batch: Batch) -> str:
    """Место позднего отказа: метка записи или связи, с которой начинается сообщение records. Сообщения без метки
    (пустая пачка, autocommit, activity) отсекает _check_call; на всякий случай — первая метка пачки."""
    labels = [it.label for it in batch.items] + [f"links[{i}]" for i in range(len(batch.links))]
    for label in sorted(labels, key=len, reverse=True):
        if message == label or message.startswith(f"{label}:"):
            return label
    return labels[0]


def _reject(conn, report: Report, batch: Batch, levels: dict, *, degraded: list, agent: str, activity,
            reason) -> Submitted:
    """Отклонённый пакет: отчёт без records — записывать нечего; уровень 5 пропущен, очередь пуста."""
    body = report.as_json(levels=levels, records=[], templates=list(batch.templates), degraded=degraded)
    del body["records"]
    cs = records.reject(conn, agent=agent, check_report=body, activity=activity, reason=reason)
    return Submitted("rejected", cs, body, [], [], {**levels, "5": "skipped"}, True)


def _is_person(agent: str) -> bool:
    return agent.startswith("person:")


def _risk(item: Prepared, report: Report, conflicts: dict[str, list[str]], departs: set[str] = frozenset(), *,
          person: bool = False) -> _Plan:
    """Риск записи (разд. 7.1): правила high_risk её шаблонов и противоречие уровня 3; предупреждения — warning.
    У записи человека риска нет: она и так проверена (замечания остаются в отчёте).

    Вопрос человеку — не всякий риск: только противоречие, отклонение от его записи (departs, метки) и «всегда» его
    собственного шаблона. Остальное сверяет Каталист. «Всегда» решения — правило ядер до 2.2.2: снимок схемы кристалла
    хранит его и после обновления, поэтому оно пропускается здесь, а не только убрано из шаблона."""
    if item.target == "atom" and cards.is_card(item.code, item.payload):
        return _Plan(item, [], False, person=person, card=True)       # карточка: ни риска, ни очереди (5.7)
    if person:
        return _Plan(item, [], False, person=True)
    origins = item.rules.risk_origins if item.rules is not None else {}
    confidence = item.payload.get("confidence")
    holds = {"always": True, "numeric": "numeric" in origins and bool(numbers.atom_numbers(item.payload)),
             "low_confidence": confidence is not None and confidence < LOW_CONFIDENCE}
    risk = [f"template:{code}:{rule}" for rule in holds if holds[rule] for code in origins.get(rule, ())
            if (code, rule) != ("decision", "always")]
    risk.extend(conflicts.get(item.label, []))
    question = (item.label in departs or bool(conflicts.get(item.label))
                or any(code not in review.SHIPPED_ALWAYS for code in origins.get("always", ())))
    warned = any(i.severity == "warning" for i in report.for_label(item.label))
    return _Plan(item, risk, warned, question)


def _decide(plan: _Plan, status: str | None) -> None:
    """Политика по статусу записи, перечитанному под блокировкой (разд. 7.1), и по агенту (спецификация 3c, разд. 5):
    запись человека — verified; правку моделью записи, текущую ревизию которой записал человек, решает человек.
    Отвергнутая запись (rejected) открытых пунктов не держит (review.CLOSING_STATUSES): пункт edit к ней сразу
    устарел бы и правка зависла бы в pending — поэтому её правка моделью идёт обычным путём, как до 3c."""
    if status in RETIRED:
        raise _Retired(plan.item, status)
    by_person = plan.owner is not None and _is_person(plan.owner) and status not in review.CLOSING_STATUSES
    # one rule for every road of a program (programs-0): its edit of a record the person wrote or checked waits for
    # the person, also when it makes a card of it; only an edit of what already is a card is a patch by fields
    if plan.card and (plan.person or status is None or plan.was_card or not (status == "verified" or by_person)):
        # «Проверено» ставит только человек кнопкой «Верно»; до того карточка — auto_verified, без пунктов (5.7)
        plan.status = "verified" if status == "verified" else "auto_verified"
        return
    if plan.person:
        if status is not None and plan.owner is not None and not _is_person(plan.owner):
            plan.status, plan.kept = status, True
            return
        plan.status = plan.person_status if status is None else "verified"
        return
    if status == "verified" or by_person:
        plan.status, plan.pending = status, True        # статус остаётся прежним до решения человека
        return
    # что сверять по смыслу — только у записи с источником или основанием: запись без них (объект — проект,
    # документ, …; шаблон object не требует ни того, ни другого) проходит автопроверку, как прежде сущность, если к ней
    # нет замечаний. needs_review — только когда есть вопрос человеку: замечание и риск без него ждут сверки
    payload = plan.item.payload
    plan.status = ("needs_review" if plan.question else "draft" if plan.warned or plan.risk
                   or payload.get("sources") or payload.get("basis") else "auto_verified")


def _changed_citation(before: list, after: list) -> bool:
    def quotes(sources):
        return sorted((str(s.get("object")), str(s.get("object_version")),
                       unicodedata.normalize("NFC", s["quote"]))
                      for s in sources if s.get("quote"))

    return bool(quotes(before)) and quotes(before) != quotes(after)


def _write(conn, batch: Batch, plans: list[_Plan], checks: dict[str, list[SourceCheck]], report: Report,
           levels: dict, degraded: list, *, agent: str, activity, reason, crystal=None,
           on_stale: str = "reject", received: bool = False, origins: dict[str, str] | None = None,
           card_origin: str | None = None) -> Submitted:
    """Транзакция записи (разд. 7.5): порядок блокировок — агент, объекты, записи по возрастанию id."""
    from .. import team

    conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
    conn.execute("SELECT pg_advisory_xact_lock_shared(%s)", (objects.OBJECTS_LOCK,))
    existing = sorted((p for p in plans if p.item.record_id is not None), key=lambda p: p.item.record_id)
    for p in existing:
        t = p.item.target
        row = conn.execute(f"SELECT status FROM {t} WHERE id = %s FOR NO KEY UPDATE", (p.item.record_id,)).fetchone()
        if row is None:
            raise records.RecordError(f"{p.item.label}: no such record")
        if p.item.propose is not None:
            _proposal(conn, p, agent=agent, status=row[0])
        elif p.item.base_revision is None and on_stale == "diverge":
            raise _NoBase(p.item)
        if p.item.propose is None and p.item.base_revision is not None:
            now = conn.execute(f"SELECT n FROM {t}_current WHERE {t}_id = %s", (p.item.record_id,)).fetchone()
            if now is not None and now[0] != p.item.base_revision \
                    and (same := _same_as_current(conn, t, p.item.record_id, p.item.payload)) is not None:
                # an edit whose text is already the current one is no divergence and no stale edit: it is answered
                # «same: main» and writes nothing, so the app drops the draft (loss-8)
                p.same = same
            elif now is None or now[0] != p.item.base_revision:
                if on_stale != "diverge" or now is None:
                    raise _Stale(p.item, p.item.base_revision, None if now is None else now[0])
                p.diverged = (p.item.base_revision, now[0])
        p.owner = authorship.text_owner(conn, p.item.record_id)
        if p.card:
            now_body = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                    (p.item.record_id,)).fetchone()
            p.was_card = now_body is not None and cards.is_card("document", now_body[0])
        p.before = row[0]
        _decide(p, row[0])
        if p.person and not p.card and t == "atom":
            current = conn.execute("SELECT payload->'sources' FROM atom_current WHERE atom_id = %s",
                                   (p.item.record_id,)).fetchone()
            if current and _changed_citation(current[0] or [], p.item.payload.get("sources") or []):
                # Сверка прежних слов с прежней цитатой не проверяет новую версию записи.
                p.status, p.kept = "draft", True
        if p.diverged is not None:
            # расхождение: текущей остаётся версия сервера, правка ждёт решения; статус записи прежний
            p.status, p.pending, p.kept = row[0], True, False
    for p in plans:
        if p.item.record_id is None:
            _decide(p, None)
    reserved: set[str] = set()                  # метки новых карточек одного пакета не совпадают
    for p in plans:
        if p.card and not received and p.same is None:
            _card_body(conn, p, card_origin or (agent if _is_person(agent) else "agent"), origins, reserved)
        elif p.card and received:
            _card_label_note(conn, p, report)
    planned = [{"label": p.item.label, "target": p.item.target, "planned_status": p.status, "risk": list(p.risk),
                **({"same": "main", "record_id": str(p.item.record_id), "revision_id": str(p.same)}
                   if p.same is not None else {})} for p in plans]
    body = report.as_json(levels=levels, records=planned, templates=list(batch.templates), degraded=degraded)
    items = [records.Item(p.item.target, p.item.payload, p.item.record_id,
                          status=p.status if p.item.record_id is None else None,
                          review_state="pending" if p.pending else "none",
                          # a proposal is its own revision even when another person's waiting one has the same text
                          checkpoint=(p.person and p.item.base_revision is not None and p.same is None)
                          or (p.item.propose is not None and p.same is None),
                          proposal=p.item.propose is not None,
                          parents=[uuid.UUID(p.branch["base_revision_id"])] if p.branch and p.same is None else None,
                          together=p.item.together if p.same is None else None,
                          restore_revision=p.item.restore_revision, text_refs=p.item.text_refs) for p in plans]
    result = records.commit(conn, items, batch.links, agent=agent, activity=activity, reason=reason,
                            check_report=body, crystal=crystal)
    cs = result.changeset_id
    at = conn.execute("SELECT created_at FROM changeset WHERE id = %s", (cs,)).fetchone()[0]
    queued: list[dict] = []
    out: list[dict] = []
    there = team.initialised(conn)              # на сервере команды повторов никто не ищет: пару называет проверка
    texts: dict = {}                            # тексты новейших версий файлов: одно чтение на пачку
    # метка записи пачки (@имя или items[i] у правки без имени) → её ссылка: кандидаты уровней 3–4 внутри пачки
    # названы меткой, а в пункте очереди человеку нужна запись, которую можно открыть
    named = {p.item.label: f"{records.PREFIX[rev.target]}:{rev.record_id}" for p, rev in zip(plans, result.revisions)}
    _distinct_pairs(conn, plans, result.revisions, named, cs, agent=agent, at=at)
    for p, rev in zip(plans, result.revisions):
        t, label = rev.target, p.item.label
        if rev.created and p.item.record_id is not None and not p.pending:
            records.set_status_locked(conn, t, rev.record_id, p.status, agent=agent, reason="autocheck", at=at)
        _verdicts(conn, t, rev.revision_id, checks.get(label, []), at)
        if rev.created and t == "atom":
            page_text.remember_quotes(conn, rev.revision_id, agent)   # новая цитата человека снимает «Забыть текст»
            if p.item.base_revision is not None:
                _keep_author(conn, rev, p.item.base_revision, agent)
        if rev.created:
            reasons = _reasons(conn, p, rev, _same_thing(report, p.item.label, named) if there else None, texts)
            if p.item.record_id is not None:
                review.close_stale(conn, t, rev.record_id, at=at)
            details = _details(p, report, named)
            for why, extra in reasons:
                # у source_changed свой вопрос — изменившийся файл: замечаний и кандидатов пакета в нём нет
                item_details = extra if why == "source_changed" else {**details, **extra}
                item = review.insert_item(conn, t, rev.record_id, rev.revision_id, why, changeset_id=cs,
                                          details=item_details, agent=agent, at=at)
                if item is not None:
                    queued.append({**item, "label": label})
        if p.item.propose is not None:
            # a newer version of the same branch closes the older one, also when it equals the main version (server-7)
            _replace_proposals(conn, p, agent=agent, at=at)
        status = conn.execute(f"SELECT status FROM {t} WHERE id = %s", (rev.record_id,)).fetchone()[0]
        state = conn.execute(f"SELECT review_state FROM {t}_revision WHERE id = %s", (rev.revision_id,)).fetchone()[0]
        out.append({"label": label, "target": t, "record_id": rev.record_id, "revision_id": rev.revision_id,
                    "created": rev.created, "status": status, "review_state": state})
    if _is_person(agent):
        # человек записал отклонение — оно проверено им самим: исходная запись выходит из оборота в этой же
        # транзакции, но только при переходе в verified (правка уже принятого отклонения ничего не выводит)
        for p, rec in zip(plans, out):
            if rec["target"] == "atom" and rec["status"] == "verified" and p.before != "verified":
                team_kinds.supersede(conn, rec["record_id"], agent=agent, at=at)
    # сверка смысла впереди у черновика: и у того, к которому есть замечание или риск без вопроса человеку
    drafts = {r["record_id"] for r in out if r["status"] == "draft"}
    compared = any(q["reason"] in ("semantic", "warning", "high_risk") and q["record_id"] in drafts for q in queued)
    return Submitted("approved", cs, body, out, queued,
                     {**levels, "5": "queued" if compared else "not_applicable"}, not queued)


def _keep_author(conn, rev, base: int, agent: str) -> None:
    """Каталист участника сменил на сервере только вид или теги записи: автор текста прежний, как и в своём кристалле
    (enrichment._apply_classify)."""
    if (agent == authorship.KEEPER_AGENT or agent.startswith(authorship.KEEPER_THERE)) and conn.execute(
            "SELECT 1 FROM atom_revision now JOIN atom_revision was ON was.atom_id = now.atom_id AND was.n = %s "
            "WHERE now.id = %s AND was.payload - '{kind,tags}'::text[] = now.payload - '{kind,tags}'::text[]",
            (base, rev.revision_id)).fetchone():
        from ..catalyst import credits
        credits.keep_text(conn, rev, base)


def _proposal(conn, p: _Plan, *, agent: str, status: str | None = None) -> None:
    """Предложение версии под блокировкой записи: ревизия ждёт решения, какой бы ни была база (решение 7 плана
    версий). База — id ревизии этой записи на сервере (номер у двух историй может совпасть, id — нет): текущая,
    прежняя или чужая ветка (продолжить её). details пункта всегда несут текущую ревизию — номер и id
    (review._take_divergent по ним узнаёт правку, вышедшую после). Открытые пункты прежнего предложения той же
    ветки (человек, устройство, запись) запоминаются в p.replaces: новое предложение их заменяет."""
    t, record_id, propose = p.item.target, p.item.record_id, p.item.propose
    if not _is_person(agent):
        raise _BadProposal(p.item, "person_only", "only a person proposes a version: an agent writes a draft for "
                                                  "the person instead")
    if status == "rejected":
        raise _BadProposal(p.item, "retired_record", "this record of the cloud crystal is rejected: a version cannot "
                                                     "be proposed to it — ask a member to restore it first")
    base = propose.get("base")
    row = conn.execute(f"SELECT n FROM {t}_revision WHERE id = %s AND {t}_id = %s",
                       (base, record_id)).fetchone() if base is not None else None
    if row is None:
        raise _BadProposal(p.item, "base_unknown", "the version names a base revision this record does not have "
                                                   "on the server: receive the record again")
    now = conn.execute(f"SELECT id, n FROM {t}_current WHERE {t}_id = %s", (record_id,)).fetchone()
    if now is None:
        raise _BadProposal(p.item, "base_unknown", "the record has no current revision on the server")
    person, device = str(propose.get("person") or ""), str(propose.get("device") or "")
    installation, name = propose.get("installation"), propose.get("device_name")
    # the same computer is one branch: the same token, the same installation, or a token that was revoked when the
    # computer disconnected and the same device name (it joined again with a new invitation, server-15)
    open_ = conn.execute(
        "SELECT i.id, i.atom_revision_id, i.details->>'device', i.details->>'installation', t.revoked_at IS NOT NULL, "
        "t.device FROM review_item i LEFT JOIN access_token t ON t.id::text = i.details->>'device' "
        "WHERE i.record_id = %s AND i.reason = 'divergence' AND i.state = ANY(%s) AND i.details->>'proposal' = 'true' "
        "AND i.details->>'person' = %s", (record_id, list(review.OPEN), person)).fetchall()
    p.replaces = [(item_id, rev) for item_id, rev, dev, inst, revoked, old_name in open_
                  if dev == device or (installation and inst == installation)
                  or (revoked and dev != device and name is not None and old_name == name)]
    if len(open_) - len(p.replaces) >= PROPOSALS_MAX:
        raise _BadProposal(p.item, "too_many_versions", f"at most {PROPOSALS_MAX} versions of one member wait at a "
                                                        "record: withdraw one first")
    p.diverged = (row[0], now[1])
    p.branch = {"proposal": True, "base_revision_id": str(base), "current_revision_id": str(now[0]),
                "person": person, "device": device, "device_name": name,
                **({"installation": installation} if installation else {})}
    # the same text as the main version is answered as what it is: already there (server-7)
    p.same = _same_as_current(conn, t, record_id, p.item.payload)


def _same_as_current(conn, t: str, record_id: uuid.UUID, payload) -> uuid.UUID | None:
    """The current revision when the sent body is exactly its text (the content hash, then the exact body)."""
    try:
        body_hash, exact = records.body_hash(conn, records.Item(t, payload, record_id))
    except records.RecordError:
        return None                  # e.g. a reference to a new record of the same unit: commit settles it
    same = conn.execute(f"SELECT id FROM {t}_current WHERE {t}_id = %s AND content_hash = %s",
                        (record_id, body_hash)).fetchone()
    if same is not None and verbatim.load(conn, t, [same[0]]).get(same[0], {}) == exact:
        return same[0]
    return None


def _replace_proposals(conn, p: _Plan, *, agent: str, at) -> None:
    """Новое предложение той же ветки заменяет прежнее в очереди: прежний пункт закрыт (obsolete, решения не было),
    прежняя ревизия — точка ветки (declined), её текст остаётся в истории."""
    for item_id, revision_id in p.replaces:
        conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = %s WHERE id = %s", (at, item_id))
        if conn.execute(f"SELECT review_state FROM {p.item.target}_revision WHERE id = %s",
                        (revision_id,)).fetchone()[0] == "pending":
            records.decide(conn, p.item.target, revision_id, False, agent=agent)


def validate(conn, target: str, record_id: uuid.UUID, payload: dict, *, agent: str) -> list[dict]:
    """Уровень 1 и виды кристалла над одним новым текстом существующей записи, без записи: тот же отказ, что у
    любой правки (принятие версии как объединение, review._take_divergent). Нарушения [{code, where, message}]."""
    crystal = conn.execute(f"SELECT crystal FROM {target} WHERE id = %s", (record_id,)).fetchone()[0]
    report = Report()
    # without agent: the rules of basis author and confidence judge what an author typed, and a merged text keeps
    # the confidence of the main version (written by a model) — the person who accepts did not type it
    batch = level1.check(conn, [Proposal(target, payload, record_id=record_id)], [], report, agent=None,
                         crystal=crystal)
    team_kinds.check(conn, batch, report, crystal=crystal, agent=agent)
    return [{"code": i.code, "where": i.where, "message": i.message} for i in report.violations()]


def _verdicts(conn, target: str, revision_id: uuid.UUID, checks: list[SourceCheck], at) -> None:
    """Итоги сверки уровня 2 — в строки source ревизии (разд. 4.7); и у ревизии с тем же телом (created = false)."""
    for c in checks:
        if c.verdict is None:
            continue
        conn.execute(f"UPDATE source SET verdict = %s, page = %s, anchor = %s, checked_at = %s "
                     f"WHERE {target}_revision_id = %s AND position = %s",
                     (c.verdict, c.page, c.anchor, at, revision_id, c.position))


def _same_thing(report: Report, label: str, named: dict[str, str]) -> dict | None:
    """Первый кандидат предупреждения same_thing записи — пара пункта duplicate: {pair, rule}; нет — None."""
    for issue in report.for_label(label):
        if issue.code == "same_thing" and issue.severity == "warning" and issue.details.get("candidates"):
            first = issue.details["candidates"][0]
            return {"pair": named.get(first["ref"], first["ref"]), "rule": first["rule"]}
    return None


def _distinct_pairs(conn, plans: list[_Plan], revisions, named: dict[str, str], cs, *, agent: str, at) -> None:
    """Объявления distinct_from пачки — в distinct_pair (план дубликатов, решение 4): пара упорядочена, повтор не
    пишется. @имя пачки разрешается в записанную запись."""
    for p, rev in zip(plans, revisions):
        for entry in p.item.distinct_ok:
            _, other = records.resolve(conn, named.get(entry["ref"], entry["ref"]))
            if other == rev.record_id:
                continue
            a, b = sorted([rev.record_id, other])
            conn.execute("INSERT INTO distinct_pair (id, a, b, reason, agent, changeset_id, created_at) "
                         "VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (a, b) WHERE withdrawn_at IS NULL DO NOTHING",
                         (uuid7(), a, b, entry["reason"], agent, cs, at))


def _reasons(conn, plan: _Plan, rev: records.Revision, duplicate: dict | None = None,
             texts: dict | None = None) -> list[tuple[str, dict]]:
    """Причины пунктов созданной ревизии (разд. 7.2): по итогу статуса, аудит и ссылки на старые версии объектов.
    duplicate — пара предупреждения same_thing на сервере команды: пункт duplicate вместо warning. Кому пункт — человеку
    или Каталисту на сверку, решает не причина, а дорожка (review.lane_sql). texts — прочитанные тексты файлов."""
    out: list[tuple[str, dict]] = []
    if plan.card and plan.diverged is None and not plan.pending:
        return out                 # карточка не получает пункта ни по одной причине (5.7)
    if plan.diverged is not None:
        out.append(("divergence", {"base_revision": plan.diverged[0], "current_revision": plan.diverged[1],
                                   # its text holds also what a card never sends (review._whole)
                                   **({"card_whole": True} if plan.card and plan.branch is None else {}),
                                   **(plan.branch or {})}))
    elif plan.person and not plan.kept:
        pass                       # запись человека проверена им самим; остаётся только вопрос о файле — source_changed
    elif plan.pending:
        out.append(("edit", {}))
    elif plan.status in ("needs_review", "draft"):
        if plan.risk:
            out.append(("high_risk", {}))
        elif duplicate is not None:
            out.append(("duplicate", duplicate))
        elif plan.warned or plan.status == "needs_review":
            out.append(("warning", {}))
        else:
            out.append(("semantic", {}))
    elif plan.status == "auto_verified" and review.audited(conn, rev.revision_id):
        out.append(("audit", {}))
    # под разделяемой блокировкой объектов новых версий не появится: что старое сейчас — старое и при фиксации
    # details — в форме review.source_changed_details, общей с пересмотром при новой версии (разд. 8.8)
    stale = review._stale_sources(conn, rev.target, rev.revision_id, texts)
    if stale:
        out.append(("source_changed", review.source_changed_details(stale)))
    return out


def _details(plan: _Plan, report: Report, named: dict[str, str]) -> dict:
    """details пункта: коды замечаний записи, риск, кандидаты уровней 3 и 4 (кандидат из пачки — ссылкой на запись)."""
    issues = report.for_label(plan.item.label)
    return {"issues": list(dict.fromkeys(i.code for i in issues)), "risk": list(plan.risk),
            "candidates": [{"code": i.code, **c, "ref": named.get(c.get("ref"), c.get("ref"))}
                           for i in issues if i.code in CANDIDATE_CODES for c in i.details.get("candidates", [])]}
