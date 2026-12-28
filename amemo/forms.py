"""Форма вида для интерфейса: TemplateView и FormField контракта из шаблонов (спецификация подпроекта 4, разд. 6a.2).

Форма есть у каждого вида атома (словарь kind), в том числе у видов-объектов семьи object (бывших классов сущностей,
спецификация objects-as-atoms), — и у вида без своего шаблона: его форму дают интерфейсы атома (и шаблон object
у вида семьи object). Правила сводятся так же, как при проверке записи (check.templates.rules_for),
поэтому форма просит ровно то, что потом проверит check.submit.

Поле формы — правило шаблона, чей путь — поле тела записи, которое заполняет человек (FORM_SKIP — нет: подпись,
пояснение, текст и источники у редактора свои; правило с [] или внутри составного поля — ограничение, а не поле),
плюс поля, которые форма показывает всегда (packs.UI_BASE), плюс величины из ui.fields
(content.values[property=X], qualifiers[property=X]). Профиль величин (parameters) — не поля формы: это значения
атомов parameter о записи, их показывает блок «Свойства» (profile.card).

Тип — из ui.fields[path].type, иначе по пути (infer). Подпись и подсказка — из ui.fields, иначе из словаря property,
иначе подпись поля записи (LABELS), иначе сам путь. Блок ui сводится по порядку применения шаблонов: поле — по path,
body, widgets и каждое свойство style — у последнего шаблона, где они заданы. Величины ui заменяют общее поле
content.values; их обязательность — ui.fields[path].required, иначе: правило content.values просит хотя бы одно
значение, поэтому величина обязательна, только если она одна.
"""
from __future__ import annotations

from dataclasses import dataclass

import psycopg

from . import packs, vocab
from .ontology import registry
from .check import templates

BODY_DEFAULT = "wanted"
WIDGETS_DEFAULT = ("sources", "links")
SCHEMES = {"atom": "kind"}
# поля тела, которые редактор записи показывает сам: правило на них — проверка, а не поле формы
FORM_SKIP = frozenset({"ref", "key", "kind", "label", "summary_plain", "body", "description",
                       "sources", "basis", "provenance", "confidence"})
VALUES = "content.values"
LABELS = {
    "about": {"ru": "О чём", "en": "About"},
    "tags": {"ru": "Теги", "en": "Tags"},
    "codes": {"ru": "Коды", "en": "Codes"},
    "aliases": {"ru": "Другие имена", "en": "Aliases"},
    "valid_from": {"ru": "Действует с", "en": "Valid from"},
    "valid_to": {"ru": "Действует до", "en": "Valid to"},
    "period": {"ru": "Действует", "en": "Valid"},
    "derived_from": {"ru": "Получено из", "en": "Derived from"},
    "rank": {"ru": "Ранг", "en": "Rank"},
    VALUES: {"ru": "Значение", "en": "Value"},
}
# перечни схемы, у которых есть словарь в базе (packs.SERVICE): поле с таким range — выбор из словаря
_ENUM_SCHEMES = packs.SERVICE


def start_of(template: dict) -> dict:
    """The text a new record of the kind begins with, {ru, en}: the hint of `body` in the block ui of its template."""
    fields = (template.get("ui") or {}).get("fields") or []
    return next((f["hint"] for f in fields if f["path"] == "body" and f.get("hint")), {})


def with_start(template: dict, start: dict, active: dict[str, dict]) -> dict:
    """The template with this starting text; an empty one takes the text away. `active` is every template of the schema
    by code. The block ui names a field only when some rule does, so a rule for `body` that asks nothing goes in with
    the text and out with it; where a template above has a rule for `body`, no own one is written over it."""
    ui = dict(template.get("ui") or {})
    fields = [dict(f) for f in ui.pop("fields", None) or []]
    entry = next((f for f in fields if f["path"] == "body"), None)
    if start and entry is None:
        fields.append({"path": "body", "hint": dict(start)})
    elif start:
        entry["hint"] = dict(start)
    elif entry is not None:
        entry.pop("hint", None)
        fields = [f for f in fields if f != {"path": "body"}]
    named = any(f["path"] == "body" for f in fields)
    rules = list(template.get("fields") or [])
    if not templates.body_rule_above({**active, template["code"]: template}, template["code"]):
        if named and not any(r["path"] == "body" for r in rules):
            rules.append({"path": "body"})
        elif not named:
            rules = [r for r in rules if r != {"path": "body"}]
    if fields:
        ui["fields"] = fields
    out = {k: v for k, v in template.items() if k not in ("fields", "ui")}
    return {**out, **({"fields": rules} if rules else {}), **({"ui": ui} if ui else {})}


@dataclass
class _Vocab:
    active: dict[str, dict]            # code шаблона → тело (template_active)
    properties: dict[str, dict]        # код величины → понятие
    via: dict[str, str]                # поле тела → вид связи, которую оно задаёт (rel.via_field)
    families: dict[str, str]           # вид атома → семья (шаблон object для семьи object без своего шаблона)


def _vocab(conn: psycopg.Connection, crystal=None, *, library=False) -> _Vocab:
    if not library and registry.available(conn):
        _, bodies, rows = registry.definitions(conn, crystal)
        return _Vocab(templates.normalize(bodies), {c: d for s, c, d, _ in rows if s == 'property'},
                      {d['via_field']: c for s, c, d, _ in rows if s == 'rel' and d.get('via_field')},
                      {c: d.get('family') or vocab.DEFAULT_FAMILY for s, c, d, _ in rows if s == 'kind'})
    rows = conn.execute("SELECT scheme, code, data FROM concept WHERE scheme IN ('property', 'rel') AND origin <> '@snapshot'").fetchall()
    return _Vocab(active=templates.library(conn),
                  properties={code: data for scheme, code, data in rows if scheme == "property"},
                  via={data["via_field"]: code for scheme, code, data in rows if scheme == "rel" and data.get("via_field")},
                  families={c: d.get('family') or vocab.DEFAULT_FAMILY for c, d in conn.execute(
                      "SELECT code,data FROM concept WHERE scheme='kind' AND origin<>'@snapshot'")})


def form_slot(path: str, target: str) -> dict | None:
    """Поле схемы, если путь — поле формы (поле тела верхнего уровня, не составное); иначе None."""
    if path == VALUES:
        return {"multivalued": True, "range": "Value"}
    if "." in path or "[" in path or path in FORM_SKIP:
        return None
    try:
        slot = packs.check_path(path, target)
    except packs.PackError:
        return None
    rng = slot.get("range", "string")
    if rng in packs.schema_classes():
        return None                       # составное поле (Scope, Content, Qualifier…) — у редактора своё
    return slot


def infer(path: str, slot: dict, rule: dict | None, ctx: _Vocab) -> tuple[str, dict]:
    """Тип поля по пути и полю схемы; вторым — уточнения FormField (scheme, accepts)."""
    # виды цели: правило kinds (устаревшее entity_classes); entity_classes в ответе — то же, до 0.3.0
    kinds = list((rule or {}).get("kinds") or (rule or {}).get("entity_classes") or [])
    if path == "about":
        return "object", {"accepts": {"entity_classes": kinds, "kinds": kinds}}
    if path == VALUES:
        return "quantity", {}
    if path in ("valid_from", "valid_to"):
        return "date", {}
    if path == "tags":
        return "tags", {}
    rng = slot.get("range", "string")
    if rng in _ENUM_SCHEMES:
        return "choice", {"scheme": _ENUM_SCHEMES[rng]}
    if path in ctx.via:
        return "record", {"accepts": {"entity_classes": kinds, "kinds": kinds, "rel": ctx.via[path]}}
    if slot.get("multivalued"):
        return "tags", {}
    return "text", {}


def _field(key: str, path: str, ftype: str, *, label: dict, required: bool, hint=None, extra=None) -> dict:
    out = {"key": key, "path": path, "label": label, "type": ftype, "required": required, "hint": hint,
           "scheme": None, "property": None, "unit": None, "accepts": None}
    out.update(extra or {})
    if ftype in ("object", "record") and out["accepts"] is None:
        out["accepts"] = {"entity_classes": [], "kinds": []}
    return out


def _ui(rules: templates.Rules, ctx: _Vocab) -> tuple[dict[str, dict], str | None, list[str] | None, dict[str, str]]:
    """Блок ui по порядку применения шаблонов: поля по path, оформление по каждому ключу отдельно."""
    fields: dict[str, dict] = {}
    style: dict[str, str] = {}
    body = widgets = None
    for applied in rules.templates:
        ui = ctx.active[applied.rpartition("@")[0]].get("ui") or {}
        for f in ui.get("fields") or []:
            fields[f["path"]] = f
        body = ui.get("body", body)
        widgets = ui.get("widgets", widgets)
        style.update(ui.get("style") or {})
    return fields, body, widgets, style


def _form(ctx: _Vocab, target: str, code: str) -> tuple[list[dict], str, list[str], dict[str, str]]:
    target = "atom"                                                    # entity — устаревшее имя того же
    rules = templates.rules_for(ctx.active, target, code, families=ctx.families)
    ui, body, widgets, style = _ui(rules, ctx)
    base = packs.UI_BASE[target]
    paths = list(base[:1])                                             # about — первым
    paths += [p for p in rules.fields if p not in paths and form_slot(p, target) is not None]
    props = [p for p in ui if packs.UI_PROPERTY.fullmatch(p)]
    if any(p.startswith(VALUES) for p in props) and VALUES in paths:
        at = paths.index(VALUES)                                       # величины ui заменяют общее «значение»
        paths[at:at + 1] = [p for p in props if p.startswith(VALUES)]
    paths += [p for p in props if p not in paths]
    paths += [p for p in base if p not in paths]
    period = "valid_from" in paths and "valid_to" in paths
    n_values = sum(1 for p in paths if p.startswith(VALUES + "["))

    out = []
    for path in paths:
        if period and path == "valid_to":
            continue
        own = ui.get(path) or {}
        prop = packs.UI_PROPERTY.fullmatch(path)
        extra: dict = {}
        if prop is not None:
            is_value = prop.group(1) == VALUES
            key, concept = prop.group(2), ctx.properties.get(prop.group(2)) or {}
            ftype = "quantity" if is_value else "text"
            # обязательность величины — из ui.fields (свои виды хранят её там); иначе правило content.values просит
            # хотя бы одно значение: обязательно поле, только если величина одна
            if own.get("required") is not None:
                required = bool(own["required"])
            else:
                required = is_value and n_values == 1 and bool((rules.fields.get(VALUES) or {}).get("required"))
            if is_value:
                extra = {"property": key, "unit": concept.get("unit")}
            label, hint = concept.get("label"), concept.get("definition")
        else:
            rule = rules.fields.get(path)
            if period and path == "valid_from":
                key, ftype = "valid", "period"
                required = any((rules.fields.get(p) or {}).get("required") for p in ("valid_from", "valid_to"))
                label = LABELS["period"]
            else:
                key = "value" if path == VALUES else path
                ftype, extra = infer(path, form_slot(path, target) or {}, rule, ctx)
                required = bool((rule or {}).get("required"))
                label = LABELS.get(path)
            hint = None
        if own.get("type"):
            ftype = own["type"]
        out.append(_field(key, path, ftype, label=own.get("label") or label or {"ru": path, "en": path},
                          hint=own.get("hint") or hint, required=required, extra=extra))
    return out, body or BODY_DEFAULT, list(widgets or WIDGETS_DEFAULT), style


def form(conn: psycopg.Connection, target: str, code: str, *, crystal=None) -> list[dict]:
    """FormField[] вида code (target atom; устаревший entity — то же)."""
    return _form(_vocab(conn, crystal), target, code)[0]


def _counts(conn: psycopg.Connection) -> dict[tuple[str, str], int]:
    """Число записей каждого вида (любого статуса) — одним запросом."""
    rows = conn.execute("SELECT kind, count(*) FROM atom GROUP BY kind").fetchall()
    return {("atom", code): n for code, n in rows}


def _links(ctx: _Vocab, code: str, rels: dict) -> list[dict]:
    """Links the kind requires or recommends (template links.required), one picker each in the record form; a
    link made by a body field (via_field, such as «О чём») is that field already."""
    rules = templates.rules_for(ctx.active, "atom", code, families=ctx.families)
    via = set(ctx.via.values())
    return [{"rel": req["rel"], "label": (rels.get(req["rel"]) or {}).get("label") or {"en": req["rel"]},
             "to_kinds": list(req.get("to_kinds") or []), "required": req.get("severity") != "warning"}
            for req in rules.required_links if req["rel"] not in via]


def views(conn: psycopg.Connection, *, target: str | None = None, code: str | None = None, crystal=None, library=False) -> list[dict]:
    """TemplateView[] видов (code — один вид), по коду. target — atom; устаревший entity (до 0.3.0) — только виды
    семьи object."""
    ctx = _vocab(conn, crystal, library=library)
    from . import records, visibility
    counts = {('atom', c): n for c, n in conn.execute(
        f"SELECT kind,count(*) FROM atom a WHERE crystal=coalesce(%s,amemo_main_crystal()) AND {visibility.sql('a')} "
        f"AND {records.in_use_sql('a')} GROUP BY kind", (crystal,))}
    only_objects = target == "entity"
    out = []
    for t in ("atom",):
        values = (conn.execute("SELECT code,data,origin FROM concept WHERE scheme='kind' AND origin<>'@snapshot' "
                               "ORDER BY code").fetchall() if library else vocab.rows(conn, SCHEMES[t], crystal))
        rows = [(c, d, origin) for c, d, origin in values
                if (code is None or c == code) and (not only_objects or d.get("family") == "object")]
        own = {body["applies_to"]: body for body in ctx.active.values()
               if body["target"] == t and body.get("applies_to")}
        rels = {code: data for code, data, _ in (
            conn.execute("SELECT code,data,origin FROM concept WHERE scheme='rel' AND origin<>'@snapshot'").fetchall()
            if library else vocab.rows(conn, "rel", crystal))}
        for c, data, origin in rows:
            fields, body, widgets, style = _form(ctx, t, c)
            template = own.get(c) or {}
            out.append({
                "code": c, "pack": origin, "label": data["label"], "target": t, "applies_to": c,
                "description": template.get("description") or data.get("definition"),
                "family": data.get("family") or vocab.DEFAULT_FAMILY,
                "form": fields, "body": body, "widgets": widgets, "links": _links(ctx, c, rels),
                **({"style": style} if style else {}),
                "editable": library and origin == "mine", "records": counts.get((t, c), 0),
            })
    return out
