"""Пакет «Мои виды» (mine) в базе: свои виды человека (спецификация подпроекта 4, разд. 6a.3).

Пакет mine — строка в таблице pack с именем mine; версия 0.0.N растёт с каждой правкой, digest — canon.content_hash
всех действующих шаблонов mine. Шаблон своего вида — строки template (каждая правка — новая version, template_active
переключается), понятие вида — concept с origin = 'mine' (scheme kind). Код вида, код шаблона и applies_to
совпадают. Вид-объект — вид атома семьи object (спецификация objects-as-atoms); черновик со старым target entity
читается как вид атома семьи object, свой вид со старым шаблоном target entity — как шаблон атома (packs.normalize).

Черновик (TemplateDraft контракта) переводится в Template схемы v1:
- поле формы — правило FieldRule (path, required; у about и полей-ссылок — kinds из accepts.kinds, устаревшее
  accepts.entity_classes — то же);
- величина content.values[property=X] / qualifiers[property=X] — запись ui.fields и правило content.values /
  qualifiers, обязательное, если обязательна хоть одна величина: отбора по property у FieldRule нет;
- период (type period) — правила valid_from и valid_to (обязательность — у valid_from);
- новое свойство: текстовое поле qualifiers[property=X] с кодом X, которого нет в словаре property, заводит понятие
  property X (origin mine, подпись — из поля, без unit); существующее понятие любого пакета не трогается. Свойство
  уходит вместе с последним своим видом, который на него ссылается, если его нет и в записях;
- подписи, подсказки и типы полей, body и widgets — блок ui;
- start — текст, с которого начинается новая запись вида: подсказка поля body в блоке ui (forms.with_start).

A saved kind keeps what a draft cannot say: the draft is laid over the stored concept and template (_over). The stamp of
a draft is the one of the view it was made from: another stamp now means another window saved the kind since. A save
puts the kind into every own crystal in the same transaction, a deletion takes it out (ontology/own.py).

Проверка — та же, что у пакета из файла: пакет mine собирается из базы и проверяется вместе с пакетами-файлами
(packs._check_templates). Запись — в одной транзакции под своим замком (db.MINE_LOCK): db.load_vocab берёт тот же замок.
Свои виды правит и удаляет только человек (person:).
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

import psycopg
import yaml
from psycopg.types.json import Jsonb

from . import canon, db, forms, lang, packs, private, team
from .check import templates as rules_of
from .model_v1 import Concept, Template
from .ontology import artifact, own

NAME = "mine"
CODE = re.compile(r"[a-z][a-z0-9_]{1,63}")
SCHEMES = forms.SCHEMES                    # target → схема понятия вида
TARGETS = {scheme: target for target, scheme in SCHEMES.items()}
FAMILIES = {"atom": ("source", "work", "object")}
BODIES = ("wanted", "required", "none")
WIDGETS = ("sources", "links", "around", "values_table", "similar", "children")
FIELD_TYPES = ("object", "record", "quantity", "date", "period", "choice", "tags", "text")
DRAFT_KEYS = frozenset({"label", "target", "family", "description", "form", "body", "widgets", "start", "stamp"})
START_MAX = 20_000                         # знаков начального текста на одном языке
USUAL = {"about": "object", "tags": "tags", "codes": "tags"}   # поля каждой формы (packs.UI_BASE) и их тип
FIELD_KEYS = frozenset({"key", "path", "label", "type", "required", "hint", "scheme", "property", "unit", "accepts"})
PERIOD = ("valid_from", "valid_to")
FIRST = (1, 0, 0)


class MineError(ValueError):
    """Отказ «Моих видов»: code — exists | in_use | invalid | not_found | forbidden | changed (вид изменили после
    того, как его прочли) | ontology_changed (кристалл занят записью); issues — замечания черновика в форме CheckIssue
    (path — путь в черновике)."""

    def __init__(self, message: str, *, code: str, issues=()):
        super().__init__(message)
        self.code = code
        self.issues = list(issues)


def _person(agent: str, what: str) -> None:
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise MineError(f"only a person (person:) {what} own kinds, not {agent}", code="forbidden")


def _version(text: str) -> tuple[int, ...]:
    try:
        return tuple(int(part) for part in text.split("."))
    except ValueError:
        return (0,)


def _issue(code: str, path: str, message: str) -> dict:
    return {"code": "template_invalid", "severity": "violation", "message": message, "path": path, "ref": code}


# --- черновик → понятие и шаблон ---

def _lang(value, path: str, issues: list, code: str, *, required: bool) -> dict | None:
    """LangString черновика: слоты ru, en — строки, непустой нужен хотя бы один (amemo.lang); None — нет (если
    можно). Пустые слоты отбрасываются."""
    if value is None:
        if required:
            issues.append(_issue(code, path, "a label is required: ru or en"))
        return None
    if not isinstance(value, dict) or set(value) - set(lang.LANGS):
        issues.append(_issue(code, path, "{ru, en} is expected"))
        return None
    for slot in lang.LANGS:
        if value.get(slot) is not None and not isinstance(value[slot], str):
            issues.append(_issue(code, f"{path}.{slot}", "a string is expected"))
            return None
    texts = {slot: text.strip() for slot, text in lang.texts(value)}
    if not texts:
        if required or value:
            issues.append(_issue(code, path, "a text in at least one language is required: ru or en"))
        return None
    return texts


def _visible(texts: dict | None, path: str, issues: list, code: str) -> None:
    """A name or a text of a kind stands in every new record and in every snapshot of the schema: no part of it may be
    marked as hidden."""
    for slot, text in (texts or {}).items():
        if private.marked(text):
            issues.append(_issue(code, f"{path}.{slot}", "take out <private>: this text goes into every new record"))


def name_text(value, path: str, issues: list, code: str) -> dict | None:
    """The name of a kind or of a property: {ru, en} with at least one of them."""
    texts = _lang(value, path, issues, code, required=True)
    _visible(texts, path, issues, code)
    return texts


def start_text(value, issues: list, code: str) -> dict:
    """The starting text of a draft, {} for none: without empty lines at the beginning and white space at the end."""
    if value is None:
        return {}
    if not isinstance(value, dict) or set(value) - set(lang.LANGS):
        issues.append(_issue(code, "start", "{ru, en} is expected"))
        return {}
    out = {}
    for slot in lang.LANGS:
        text = value.get(slot)
        if text is not None and not isinstance(text, str):
            issues.append(_issue(code, f"start.{slot}", "a string is expected"))
        elif text and text.strip():
            out[slot] = re.sub(r"\A\s*\n", "", text).rstrip()
            if len(out[slot]) > START_MAX:
                issues.append(_issue(code, f"start.{slot}", f"the text is over {START_MAX} characters"))
    _visible(out, "start", issues, code)
    return out


def _field(code: str, target: str, i: int, f, issues: list, properties: set[str]) -> list[tuple[str, dict, dict]]:
    """Поле формы черновика → [(путь, правило или {}, запись ui.fields)]; у периода — два пути."""
    at = f"form[{i}]"
    if not isinstance(f, dict):
        issues.append(_issue(code, at, "a FormField object is expected"))
        return []
    if extra := sorted(set(f) - FIELD_KEYS):
        issues.append(_issue(code, at, f"extra fields: {', '.join(extra)}"))
    path, ftype, required = f.get("path"), f.get("type"), f.get("required", False)
    label = name_text(f.get("label"), f"{at}.label", issues, code)
    hint = _lang(f.get("hint"), f"{at}.hint", issues, code, required=False)
    if ftype not in FIELD_TYPES:
        issues.append(_issue(code, f"{at}.type", f"type {ftype!r}: one of {', '.join(FIELD_TYPES)} is expected"))
        return []
    if not isinstance(required, bool):
        issues.append(_issue(code, f"{at}.required", "true or false is expected"))
        return []
    if not isinstance(path, str) or not path:
        issues.append(_issue(code, f"{at}.path", "the path of a field in the record body is required"))
        return []
    ui = {"path": path, "type": ftype, **({"label": label} if label else {}), **({"hint": hint} if hint else {})}
    prop = packs.UI_PROPERTY.fullmatch(path)
    if prop is not None:
        if target != "atom":
            issues.append(_issue(code, f"{at}.path", "only the body of an atom has properties"))
            return []
        if prop.group(2) not in properties:
            # своё текстовое свойство (qualifiers) заводится вместе с видом; величина с единицей — только из словаря
            if prop.group(1) != "qualifiers" or ftype != "text":
                issues.append(_issue(code, f"{at}.path", f"the property {prop.group(2)} is not in the property "
                                                         "vocabulary"))
                return []
            if not CODE.fullmatch(prop.group(2)):
                issues.append(_issue(code, f"{at}.path", f"property code {prop.group(2)}: Latin letters, digits and _, "
                                                         "starting with a letter, 2–64 characters"))
                return []
        if f.get("property") not in (None, prop.group(2)):
            issues.append(_issue(code, f"{at}.property", f"the path names the property {prop.group(2)}, "
                                                         f"not {f.get('property')}"))
            return []
        # обязательность величины — в ui: общее правило content.values просит лишь хотя бы одно значение
        return [(path, {"path": prop.group(1), "required": required}, {**ui, "required": required})]
    if ftype == "period":
        if path not in (*PERIOD, "valid"):
            issues.append(_issue(code, f"{at}.path", "a period is set by the path valid_from"))
            return []
        ui["path"] = "valid_from"
        first = {"path": "valid_from", **({"required": True} if required else {})}
        return [("valid_from", first, ui), ("valid_to", {"path": "valid_to"}, {})]
    if path not in packs.UI_BASE[target] and forms.form_slot(path, target) is None:
        issues.append(_issue(code, f"{at}.path", f"{path} is not a form field of {target}: a top-level field of the "
                                                 "record body "
                                                 "that a person fills in, or a property, is expected"))
        return []
    rule: dict = {"path": path, **({"required": True} if required else {})}
    accepts = f.get("accepts") if isinstance(f.get("accepts"), dict) else {}
    key = "kinds" if accepts.get("kinds") else "entity_classes"
    kinds = accepts.get(key) or []
    if ftype in ("object", "record") and kinds:
        if not isinstance(kinds, list) or not all(isinstance(c, str) for c in kinds):
            issues.append(_issue(code, f"{at}.accepts.{key}", "a list of codes is expected"))
            return []
        rule["kinds"] = list(kinds)
    if path in packs.UI_BASE[target] and len(rule) == 1:
        rule = {}                                  # поле формы показывается и без правила: правило не нужно
    return [(path, rule, ui)]


def _translate(code: str, target: str, form: list, issues: list, properties: set[str]) -> tuple[dict, dict, set]:
    """A form as what it says in a template: rules by path, fields of the block ui by path, all the paths it holds."""
    rules: dict[str, dict] = {}
    ui_fields: dict[str, dict] = {}
    paths: set[str] = set()
    for i, f in enumerate(form):
        for path, rule, ui in _field(code, target, i, f, issues, properties):
            if path in paths:
                issues.append(_issue(code, f"form[{i}].path", f"the path {path} is already in the form"))
                continue
            paths.add(path)
            if ui:
                ui_fields[ui["path"]] = ui
            if not rule:
                continue
            if rule["path"] in rules:                 # общее правило величин: обязательно, если обязательна хоть одна
                same = rules[rule["path"]]
                same["required"] = same.get("required", False) or rule.get("required", False)
            else:
                rules[rule["path"]] = dict(rule)
    rules = {path: {k: v for k, v in r.items() if not (k == "required" and v is False)} for path, r in rules.items()}
    return rules, ui_fields, paths


def _lay(stored: dict, before: dict | None, after: dict, keys: tuple[str, ...]) -> dict:
    """The stored rule or field with those of the keys that the draft changed."""
    out = dict(stored)
    for key in keys:
        if (before or {}).get(key) != after.get(key):
            out.pop(key, None)
            if key in after:
                out[key] = after[key]
    return out


def _over(conn: psycopg.Connection, stored: own.Kind, view: dict, rules: dict, ui_fields: dict, paths: set[str],
          properties: set[str]) -> tuple[list[dict], list[dict]]:
    """Rules and fields of the stored template under the draft. The form the person saw and the form they sent are
    translated the same way, and only the difference is written: a rule keeps the words the form has no place for, a
    field taken out of the form goes with its rule, a rule the form never showed stays."""
    code = view["code"]
    template = rules_of.normalize({code: stored.template})[code]
    shown_rules, shown_ui, shown = _translate(code, view["target"], view["form"], [], properties)
    acting = forms.acting_rules(conn, code)
    own_rules = {r["path"]: r for r in template.get("fields") or []}
    own_ui = {f["path"]: f for f in (template.get("ui") or {}).get("fields") or []}
    fields = []
    for path in [*rules, *(p for p in own_rules if p not in rules)]:
        before, after = shown_rules.get(path), rules.get(path)
        if after is None and path not in paths and (before is not None or path in shown):
            continue
        if before == after:
            fields += [own_rules[path]] if path in own_rules else []
            continue
        rule = _lay(own_rules.get(path) or acting.get(path) or {"path": path}, before, after or {},
                    ("required", "kinds"))
        if path in own_rules or rule != acting.get(path):
            fields += [] if rule == {"path": path} and path in packs.UI_BASE["atom"] else [rule]
    out = []
    for path in [*ui_fields, *(p for p in own_ui if p not in ui_fields and p not in shown_ui)]:
        field = own_ui.get(path)
        if path in ui_fields and shown_ui.get(path) != ui_fields[path]:
            field = _lay(field or {"path": path}, shown_ui.get(path), ui_fields[path],
                         ("label", "hint", "type", "required"))
        # «О чём», «Теги», «Коды» under their usual names are in every form: a template does not repeat them
        usual = {"path": path, "label": forms.LABELS.get(path), "type": USUAL.get(path)}
        if field and not (path in USUAL and all(usual.get(k) == v for k, v in field.items())):
            out.append(field)
    return fields, out


def build(conn: psycopg.Connection, code: str, draft, *, version: str = "1.0.0", stored: own.Kind | None = None,
          view: dict | None = None) -> tuple[Concept, Template]:
    """Понятие вида и шаблон из черновика; ошибки черновика — MineError(invalid) со всеми замечаниями. stored — вид,
    который уже есть, view — его форма сейчас: черновик ложится поверх него (_over)."""
    if not isinstance(code, str) or not CODE.fullmatch(code):
        raise MineError(f"kind code {code!r}: [a-z][a-z0-9_]{{1,63}} is expected", code="invalid",
                        issues=[_issue(str(code), "code", "kind code: Latin letters, digits and _, starting with a "
                                                          "letter, 2–64 characters")])
    if not isinstance(draft, dict):
        raise MineError("kind draft: a TemplateDraft object is expected", code="invalid",
                        issues=[_issue(code, "", "a TemplateDraft object is expected")])
    issues: list[dict] = []
    if extra := sorted(set(draft) - DRAFT_KEYS):
        issues.append(_issue(code, "", f"extra fields: {', '.join(extra)}"))
    target, family = draft.get("target"), draft.get("family")
    if target == "entity":                     # устаревший черновик (до 0.3.0): вид-объект — вид атома семьи object
        target, family = "atom", family or "object"
    if target not in SCHEMES:
        issues.append(_issue(code, "target", "target: atom"))
        target = None
    if target and family not in FAMILIES[target]:
        issues.append(_issue(code, "family", f"the family of a kind: {' or '.join(FAMILIES[target])}, not {family!r}"))
    label = name_text(draft.get("label"), "label", issues, code)
    description = _lang(draft.get("description"), "description", issues, code, required=False)
    body = draft.get("body")
    if body not in BODIES:
        issues.append(_issue(code, "body", f"body: {', '.join(BODIES)}"))
    widgets = draft.get("widgets")
    if not isinstance(widgets, list) or not all(w in WIDGETS for w in widgets) or len(set(widgets)) != len(widgets):
        issues.append(_issue(code, "widgets", f"widgets: a list without repeats from {', '.join(WIDGETS)}"))
    form = draft.get("form")
    if not isinstance(form, list):
        issues.append(_issue(code, "form", "form: a list of fields is expected"))
        form = []
    start = start_text(draft["start"], issues, code) if "start" in draft else None
    properties = {c for (c,) in conn.execute("SELECT code FROM concept WHERE scheme = 'property'").fetchall()}
    rules, ui_fields, paths = _translate(code, target, form if target else [], issues, properties)
    if issues:
        raise MineError(f"kind {code}: the draft did not pass the check ({len(issues)})", code="invalid", issues=issues)
    if start and body == "none":
        body = forms.BODY_DEFAULT                     # a text needs its field
    if stored is None:
        fields, shown = list(rules.values()), list(ui_fields.values())
        # вид-объект: подпись обязательна, «простыми словами» и источник — нет (шаблон ядра object)
        concept, template, ui = {}, {"extends": ["object"]} if family == "object" else {}, {}
    else:
        fields, shown = _over(conn, stored, view, rules, ui_fields, paths, properties)
        concept = {k: v for k, v in stored.concept.items() if k != "definition"}
        template = {k: v for k, v in rules_of.normalize({code: stored.template})[code].items()
                    if k not in ("description", "fields", "ui", rules_of.OBJECT_INTERFACE)}
        ui = {k: v for k, v in (stored.template.get("ui") or {}).items() if k != "fields"}
        above = [e for e in template.pop("extends", None) or [] if e != "object" or family == "object"]
        if family == "object" and stored.concept.get("family") != "object" and "object" not in above:
            above.insert(0, "object")
        template |= {"extends": above} if above else {}
        start = forms.start_of(stored.template) if start is None else start
    template |= {"code": code, "version": version, "target": target, "applies_to": code,
                 **({"description": description} if description else {}),
                 **({"fields": fields} if fields else {}),
                 "ui": {**ui, "body": body, "widgets": widgets, **({"fields": shown} if shown else {})}}
    template = forms.with_start(template, start or {}, rules_of.library(conn))
    concept |= {"scheme": SCHEMES[target], "code": code, "label": label,
                **({"definition": description} if description else {}),
                "family": family}
    try:
        return (Concept.model_validate_json(json.dumps(concept, ensure_ascii=False), strict=True),
                Template.model_validate_json(json.dumps(template, ensure_ascii=False), strict=True))
    except ValueError as e:
        raise MineError(f"kind {code}: {e}", code="invalid", issues=[_issue(code, "", str(e))]) from e


# --- пакет mine из базы ---

def _concepts(conn: psycopg.Connection) -> dict[str, Concept]:
    rows = conn.execute("SELECT data FROM concept WHERE origin = %s AND scheme = 'kind' "
                        "ORDER BY code", (NAME,)).fetchall()
    return {c.code: c for c in (Concept.model_validate(data) for (data,) in rows)}


def _props(conn: psycopg.Connection) -> list[Concept]:
    """Свойства, которые завели свои виды: понятия property с origin mine."""
    rows = conn.execute("SELECT data FROM concept WHERE origin = %s AND scheme = 'property' ORDER BY code",
                        (NAME,)).fetchall()
    return [Concept.model_validate(data) for (data,) in rows]


def _new_props(conn: psycopg.Connection, body: dict) -> list[Concept]:
    """Понятия свойств, которые вводит шаблон своего вида: текстовые поля qualifiers[property=X] с кодом, которого
    нет в словаре property; подпись — из поля ui."""
    known = {c for (c,) in conn.execute("SELECT code FROM concept WHERE scheme = 'property'").fetchall()}
    out: dict[str, Concept] = {}
    for f in (body.get("ui") or {}).get("fields") or []:
        m = packs.UI_PROPERTY.fullmatch(f["path"])
        if m is None or m.group(1) != "qualifiers" or m.group(2) in known or f.get("type") != "text":
            continue
        label = f.get("label") or {"ru": m.group(2)}
        out[m.group(2)] = Concept.model_validate_json(
            json.dumps({"scheme": "property", "code": m.group(2), "label": label}, ensure_ascii=False), strict=True)
    return list(out.values())


def _gc_props(conn: psycopg.Connection) -> None:
    """Убрать свойства mine, на которые больше не ссылается ни свой вид, ни текущая запись, ни действующая связь
    (у атома и у связи — qualifiers)."""
    used = {code for scheme, code in refs(conn) if scheme == "property"}
    for c in _props(conn):
        if c.code in used:
            continue
        in_records = conn.execute(
            "SELECT 1 FROM atom_current WHERE payload->'qualifiers' @> jsonb_build_array(jsonb_build_object("
            "'property', %s::text)) UNION ALL SELECT 1 FROM link WHERE retired_at IS NULL AND qualifiers @> "
            "jsonb_build_array(jsonb_build_object('property', %s::text)) LIMIT 1", (c.code, c.code)).fetchone()
        if in_records is None:
            conn.execute("DELETE FROM concept WHERE scheme = 'property' AND code = %s AND origin = %s",
                         (c.code, NAME))


def _active(conn: psycopg.Connection) -> dict[str, dict]:
    """code → тело действующего шаблона своего вида."""
    rows = conn.execute(
        "SELECT t.code, t.body FROM template_active a JOIN template t ON t.code = a.code AND t.version = a.version "
        "WHERE EXISTS (SELECT 1 FROM concept c WHERE c.code = a.code AND c.origin = %s "
        "AND c.scheme = 'kind') ORDER BY t.code", (NAME,)).fetchall()
    return dict(rows)


def templates(conn: psycopg.Connection) -> list[dict]:
    """Тела действующих шаблонов своих видов по коду."""
    return list(_active(conn).values())


def _digest(bodies) -> str:
    return canon.content_hash({"templates": sorted(bodies, key=lambda b: b["code"])})


def _pack_version(conn: psycopg.Connection) -> str:
    versions = [v for (v,) in conn.execute("SELECT version FROM pack WHERE name = %s", (NAME,)).fetchall()]
    return max(versions, key=_version) if versions else "0.0.0"


def pack_row(conn: psycopg.Connection) -> dict:
    """Последняя версия пакета mine в таблице pack: name, version, digest, requires (как у пакетов в манифесте)."""
    version = _pack_version(conn)
    digest = conn.execute("SELECT digest FROM pack WHERE name = %s AND version = %s", (NAME, version)).fetchone()
    return {"name": NAME, "version": version, "digest": digest[0] if digest else "", "requires": {}}


def _make_pack(version: str, concepts: list[Concept], bodies: list[dict]) -> packs.Pack:
    tpls = [Template.model_validate_json(json.dumps(b, ensure_ascii=False), strict=True) for b in bodies]
    return packs.Pack(name=NAME, version=version, path=Path(NAME), concepts=concepts, templates=tpls,
                      digest=_digest(bodies) if bodies else "",
                      template_files={t.code: Path(NAME) / "templates" / f"{t.code}.yaml" for t in tpls}, requires={})


def as_pack(conn: psycopg.Connection) -> packs.Pack:
    """Пакет mine, собранный из базы: понятия своих видов и их действующие шаблоны."""
    return _make_pack(_pack_version(conn), [*_concepts(conn).values(), *_props(conn)], templates(conn))


def refs(conn: psycopg.Connection) -> set[tuple[str, str]]:
    """Коды словарей, на которые ссылаются действующие шаблоны своих видов: (scheme, code) — виды атомов и
    типы селекторов правил, виды связей и виды их целей, величины ui.fields и параметров профиля."""
    out: set[tuple[str, str]] = set()
    for body in rules_of.normalize({b["code"]: b for b in templates(conn)}).values():
        for rule in body.get("fields") or []:
            out |= {("kind", c) for c in rule.get("kinds") or []}
            out |= {("selector_type", c) for c in rule.get("selector_types") or []}
        links = body.get("links") or {}
        out |= {("rel", r) for r in links.get("allowed") or []}
        for req in links.get("required") or []:
            out.add(("rel", req["rel"]))
            out |= {("kind", c) for c in req.get("to_kinds") or []}
        for p in body.get("parameters") or []:
            out.add(("property", p["property"]))
        for f in (body.get("ui") or {}).get("fields") or []:
            if (m := packs.UI_PROPERTY.fullmatch(f["path"])) is not None:
                out.add(("property", m.group(2)))
    return out


def _check(loaded: list[packs.Pack], version: str, concepts: list[Concept], bodies: list[dict]) -> None:
    """Проверка пакета mine вместе с пакетами-файлами — та же, что у пакета из файла."""
    packs._check_templates([*loaded, _make_pack(version, concepts, bodies)])


def _bump(conn: psycopg.Connection, now: datetime) -> str:
    """Новая версия пакета mine (0.0.N+1) с digest действующих шаблонов."""
    major, minor, patch = (_version(_pack_version(conn)) + (0, 0, 0))[:3]
    version = f"{major}.{minor}.{patch + 1}"
    conn.execute("INSERT INTO pack (name, version, digest, requires, loaded_at) VALUES (%s, %s, %s, %s, %s)",
                 (NAME, version, _digest(templates(conn)), Jsonb({}), now))
    return version


def _file_codes(loaded: list[packs.Pack]) -> tuple[dict[tuple[str, str], str], dict[str, str]]:
    """(scheme, code) понятий и коды шаблонов пакетов-файлов → имя пакета."""
    concepts = {(c.scheme, c.code): p.name for p in loaded for c in p.concepts}
    tpls = {t.code: p.name for p in loaded for t in p.templates}
    return concepts, tpls


def _save(conn: psycopg.Connection, concept: Concept, template: Template, loaded: list[packs.Pack]) -> bool:
    """Записать понятие и шаблон своего вида в открытой транзакции под MINE_LOCK; True — что-то изменилось.

    Тот же вид (понятие и тело шаблона без version) ничего не меняет; правка — следующая версия шаблона (номер
    тела — если таких версий кода в template ещё нет) и новая версия пакета mine."""
    code = concept.code
    alias = conn.execute("SELECT kind FROM kind_alias WHERE alias = %s AND retired_at IS NULL", (code,)).fetchone()
    if alias:
        raise MineError(f"the code {code} is a reviewed alias of {alias[0]}", code="exists")
    file_concepts, file_templates = _file_codes(loaded)
    # код вида не должен быть занят видом пакета: веб и ссылки различают вид по коду
    owner = file_templates.get(code) or file_concepts.get(("kind", code))
    row = conn.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = %s "
                       "AND origin <> %s LIMIT 1", (code, NAME)).fetchone()
    if owner is None and row is not None:
        owner = row[0]
    if owner is not None:
        raise MineError(f"the code {code} is already taken by a kind of the pack {owner}", code="exists")
    concepts = _concepts(conn)
    active = _active(conn)
    body = template.model_dump(mode="json", exclude_none=True)
    data = concept.model_dump(mode="json", exclude_none=True)
    old = active.get(code)
    if (old is not None and {**old, "version": ""} == {**body, "version": ""}
            and concepts[code].model_dump(mode="json", exclude_none=True) == data):
        return False
    versions = [v for (v,) in conn.execute("SELECT version FROM template WHERE code = %s", (code,))]
    if versions:
        major, minor, patch = (_version(max(versions, key=_version)) + (0, 0, 0))[:3]
        body["version"] = f"{major}.{minor}.{patch + 1}"
    bodies = [b for c, b in active.items() if c != code] + [body]
    props = _new_props(conn, body)
    try:
        _check(loaded, _pack_version(conn),
               [*(c for k, c in concepts.items() if k != code), concept, *_props(conn), *props], bodies)
    except packs.PackError as e:
        raise MineError(f"kind {code}: {e}", code="invalid", issues=[_issue(code, "", str(e))]) from e
    now = datetime.now(timezone.utc)
    for prop in props:
        db._upsert_concept(conn, prop, NAME, now)
    db._upsert_concept(conn, concept, NAME, now)
    conn.execute("INSERT INTO template (code, version, target, applies_to, body, body_hash, loaded_at) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                 (code, body["version"], body["target"], code, Jsonb(body), canon.content_hash(body), now))
    conn.execute("INSERT INTO template_active (code, version) VALUES (%s, %s) "
                 "ON CONFLICT (code) DO UPDATE SET version = EXCLUDED.version", (code, body["version"]))
    _gc_props(conn)                       # правка могла убрать поле со своим свойством
    _bump(conn, now)
    return True


def _norm_field(f: dict) -> tuple:
    path = "valid_from" if f.get("type") == "period" else f.get("path")
    accepts = f.get("accepts") if isinstance(f.get("accepts"), dict) else {}
    return (path, f.get("type"), bool(f.get("required")), json.dumps(f.get("label"), sort_keys=True),
            json.dumps(f.get("hint"), sort_keys=True),
            tuple(sorted(accepts.get("kinds") or accepts.get("entity_classes") or [])))


def _norm(draft: dict) -> tuple:
    """Черновик или TemplateView в сравнимом виде: то, что форма показывает человеку, без служебных полей
    (key, unit, scheme, property — они следуют из пути и словаря). The text is compared as it is kept (start_text)."""
    target, family = draft.get("target"), draft.get("family")
    if target == "entity":
        target, family = "atom", family or "object"
    return (json.dumps(draft.get("label"), sort_keys=True), target, family,
            json.dumps(draft.get("description"), sort_keys=True), draft.get("body"), tuple(draft.get("widgets") or ()),
            tuple(_norm_field(f) for f in draft.get("form") or [] if isinstance(f, dict)),
            json.dumps(start_text(draft.get("start"), [], ""), sort_keys=True))


def put(conn: psycopg.Connection, code: str, draft, *, agent: str) -> dict:
    """Свой вид по черновику: новый — шаблон 1.0.0, правка — следующая версия шаблона; тот же черновик ничего не
    меняет. Пакет mine получает новую версию при каждой правке. Вернуть TemplateView вида.

    «Тот же» — и черновик, который совпадает с формой вида из GET /templates: веб присылает обратно форму с
    подписями и подсказками по умолчанию (из словаря property), и пересохранение без правок не должно поднимать
    версию."""
    db.require_autocommit(conn)
    _person(agent, "edits")
    loaded = packs.load_packs()
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (db.MINE_LOCK,))
        was = own.kinds(conn, code).get(code)
        [view] = _view(conn, code) if was else [None]
        stamp = draft.get("stamp") if isinstance(draft, dict) else None
        if stamp is not None and stamp != (view or {}).get("stamp"):
            raise MineError(f"the kind {code} was changed after it was read: read it again", code="changed")
        concept, template = build(conn, code, draft, stored=was, view=view)
        if was is None:
            _free(conn, concept)
        # an absent text is the one that is kept
        if not (view and _norm(view) == _norm({"start": view.get("start"), **draft})):
            _save(conn, concept, template, loaded)
        own.put(conn, was, own.kinds(conn, code)[code])
        [view] = _view(conn, code)
    return view


def _view(conn: psycopg.Connection, code: str) -> list[dict]:
    return forms.views(conn, target="atom", code=code, library=True)


def _free(conn: psycopg.Connection, concept: Concept) -> None:
    """The code of a new kind is free in the library (_save looks there), among the kinds out of the box and in the
    schemas of all own crystals."""
    if any(c["code"] == concept.code for c in artifact.BOX_KINDS):
        raise MineError(f"the code {concept.code} is already taken by a kind out of the box", code="exists")
    if own.taken(conn, concept.model_dump(mode="json", exclude_none=True)):
        raise MineError(f"the code {concept.code} is already taken by a kind of a crystal", code="exists")


# --- пакет mine на диске и из подборки ---

def _pack_kinds(pack: packs.Pack) -> list[tuple[Concept, Template]]:
    """Свои виды пакета mine с диска: понятие вида и его шаблон; сначала виды-объекты (семья object) — на них
    ссылаются другие виды (about). Шаблон старого формата (target entity) читается как шаблон атома. Пакет не по
    правилам «Моих видов» — MineError(invalid)."""
    concepts = {c.code: c for c in pack.concepts}
    kinds = []
    for t in packs.as_atom_templates(pack.templates):
        c = concepts.pop(t.code, None)
        where = f"pack {pack.name}: template {t.code}"
        if c is None or c.scheme != SCHEMES.get(t.target):
            raise MineError(f"{where}: no kind concept {SCHEMES.get(t.target, '?')}.{t.code}", code="invalid")
        if not CODE.fullmatch(t.code) or t.applies_to != t.code:
            raise MineError(f"{where}: the code of an own kind is [a-z][a-z0-9_]{{1,63}}, applies_to is the same code",
                            code="invalid")
        family = getattr(c.family, "value", c.family)
        if family not in FAMILIES.get(t.target, (None,)):
            raise MineError(f"{where}: the kind family {c.family!r} does not fit the rules of {t.target}",
                            code="invalid")
        kinds.append((c, t))
    # свойства своих видов (vocab/property.yaml) едут без шаблона: _save заводит их по полям шаблона
    loose = sorted(code for code, c in concepts.items() if c.scheme != "property")
    if loose:
        raise MineError(f"pack {pack.name}: concepts without a template: {', '.join(loose)}", code="invalid")
    return sorted(kinds, key=lambda k: (getattr(k[0].family, "value", k[0].family) != "object", k[0].code))


def read_pack(folder: Path) -> list[tuple[Concept, Template]]:
    """Свои виды из папки пакета mine (packs/mine/ подборки): строгая проверка, как у пакета из файла."""
    try:
        pack = packs.load_pack(folder)
    except packs.PackError as e:
        raise MineError(f"the pack of own kinds (packs/mine): {e}", code="invalid") from e
    if pack.name != NAME:
        raise MineError(f"the pack of own kinds (packs/mine): the name is {pack.name}, not {NAME}", code="invalid")
    return _pack_kinds(pack)


def write_pack(conn: psycopg.Connection, folder: Path) -> packs.Pack:
    """Записать пакет mine из базы в папку folder как обычный пакет: pack.yaml, vocab/<scheme>.yaml с понятиями
    своих видов и templates/<code>.yaml с действующими шаблонами. Вернуть пакет."""
    pack = as_pack(conn)
    folder = Path(folder)
    (folder / "vocab").mkdir(parents=True, exist_ok=True)
    (folder / "templates").mkdir(exist_ok=True)

    def dump(path: Path, data) -> None:
        path.write_text(yaml.safe_dump(data, allow_unicode=True, sort_keys=False), encoding="utf-8")

    dump(folder / "pack.yaml", {"name": NAME, "version": pack.version,
                                "title": "Мои виды", "description": "Свои виды, собранные из кристалла."})
    for scheme in sorted({c.scheme for c in pack.concepts}):
        dump(folder / "vocab" / f"{scheme}.yaml",
             {"scheme": scheme, "concepts": [{k: v for k, v in c.model_dump(mode="json", exclude_none=True).items()
                                              if k != "scheme"} for c in pack.concepts if c.scheme == scheme]})
    for t in pack.templates:
        dump(folder / "templates" / f"{t.code}.yaml", t.model_dump(mode="json", exclude_none=True))
    return pack


def compare(conn: psycopg.Connection, kinds: list[tuple[Concept, Template]], *,
            crystal=None) -> tuple[list[str], list[str]]:
    """Свои виды подборки против базы: (коды, которых в базе нет, — их добавит adopt; коллизии — тот же код с другим
    содержимым или код, занятый пакетом из файла). Совпавшие виды (тело шаблона без version) — ни там, ни там.
    crystal — the own crystal the records go to (None: the main one): there the code may already mean another kind."""
    concepts, active = _concepts(conn), _active(conn)
    rows = conn.execute("SELECT scheme, code, origin FROM concept WHERE scheme = 'kind' "
                        "AND code = ANY(%s)", ([c.code for c, _ in kinds],)).fetchall()
    taken = {c: o for s, c, o in rows if o != NAME}
    tpls = {c for (c,) in conn.execute("SELECT code FROM template_active WHERE code = ANY(%s)",
                                       ([c.code for c, _ in kinds],))}
    home = crystal or conn.execute("SELECT amemo_main_crystal()").fetchone()[0]
    homes = [h for h in own.homes(conn) if h == home]
    new, collisions = [], []
    for c, t in kinds:
        if c.code in taken or (c.code in tpls and c.code not in active):
            owner = f"a kind of the pack {taken[c.code]}" if c.code in taken else "a template of a pack"
            collisions.append(f"packs/mine: the code of the own kind {c.code} is already taken by {owner}")
            continue
        if c.code not in concepts and own.taken(conn, c.model_dump(mode="json", exclude_none=True), homes):
            collisions.append(f"packs/mine: the code of the own kind {c.code} is already taken in the crystal")
            continue
        if c.code not in concepts:
            new.append(c.code)
            continue
        body = t.model_dump(mode="json", exclude_none=True)
        if (concepts[c.code].model_dump(mode="json", exclude_none=True) != c.model_dump(mode="json", exclude_none=True)
                or {**active.get(c.code, {}), "version": ""} != {**body, "version": ""}):
            collisions.append(f"packs/mine: the own kind {c.code} differs in the crystal — rename one of them")
    return new, collisions


def adopt(conn: psycopg.Connection, kinds: list[tuple[Concept, Template]], *, agent: str,
          dry_run: bool = False, crystal=None) -> list[str]:
    """Добавить в mine свои виды из подборки (read_pack), которых в базе нет; вернуть их коды. Вид с тем же кодом и
    другим содержимым или код пакета из файла — MineError(exists). Идёт в транзакции вызывающего (или своей):
    импорт пробует виды в транзакции, которую откатывает (dry_run — без проверки, что вливает человек)."""
    db.require_autocommit(conn)
    if not dry_run:
        _person(agent, "adds")
    loaded = packs.load_packs()
    added = []
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (db.MINE_LOCK,))
        new, collisions = compare(conn, kinds, crystal=crystal)
        if collisions:
            raise MineError("; ".join(collisions), code="exists")
        for concept, template in kinds:
            if concept.code in new:
                _save(conn, concept, template, loaded)
                own.put(conn, None, own.kinds(conn, concept.code)[concept.code])
                added.append(concept.code)
    return added


def delete(conn: psycopg.Connection, code: str, *, agent: str) -> None:
    """Удалить свой вид: есть записи этого вида (любого статуса) в своих кристаллах — MineError(in_use); иначе шаблон
    уходит из template_active, понятие удаляется, пакет mine получает новую версию, вид уходит из своих кристаллов.
    Старые версии шаблона остаются. A copy of a cloud record does not count: its kind belongs to the server."""
    db.require_autocommit(conn)
    _person(agent, "deletes")
    loaded = packs.load_packs()
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (db.MINE_LOCK,))
        concepts = _concepts(conn)
        if code not in concepts:
            raise MineError(f"no own kind {code}", code="not_found")
        scheme = "kind"
        alias = conn.execute("SELECT alias FROM kind_alias WHERE kind = %s AND retired_at IS NULL ORDER BY alias LIMIT 1",
                             (code,)).fetchone()
        if alias:
            raise MineError(f"the kind {code} has an active alias {alias[0]} — retire it first", code="in_use")
        # nobody writes until the end: a record written now would be left without its kind
        with own.short_wait(conn):
            conn.execute("LOCK TABLE atom, atom_revision, link IN SHARE ROW EXCLUSIVE MODE")
        homes = own.homes(conn)
        n = conn.execute("SELECT count(*) FROM atom WHERE kind = %s AND (crystal = ANY(%s) OR %s)",
                         (code, homes, team.initialised(conn))).fetchone()[0]
        if n:
            raise MineError(f"the kind {code} has records: {n} — change their kind first", code="in_use")
        bodies = [b for c, b in _active(conn).items() if c != code]
        try:
            _check(loaded, _pack_version(conn), [*(c for k, c in concepts.items() if k != code), *_props(conn)],
                   bodies)
        except packs.PackError as e:
            raise MineError(f"another own kind refers to the kind {code}: {e}", code="in_use") from e
        if was := own.kinds(conn, code).get(code):
            own.drop(conn, was)
        conn.execute("DELETE FROM template_active WHERE code = %s", (code,))
        try:
            conn.execute("DELETE FROM concept WHERE scheme = %s AND code = %s", (scheme, code))
        except psycopg.errors.ForeignKeyViolation as e:
            # a record from before the schemas of crystals names the definition of the library itself
            raise MineError(f"the kind {code} got records — change their kind first", code="in_use") from e
        _gc_props(conn)                   # свойства, которые были только у этого вида
        _bump(conn, datetime.now(timezone.utc))
