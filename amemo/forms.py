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
иначе подпись поля записи (LABELS), иначе «Поле». Блок ui сводится по порядку применения шаблонов: поле — по path,
body, widgets и каждое свойство style — у последнего шаблона, где они заданы. Величины ui заменяют общее поле
content.values; их обязательность — ui.fields[path].required, иначе: правило content.values просит хотя бы одно
значение, поэтому величина обязательна, только если она одна.

A kind also has a starting text, `start`: the hint of `body` in the block ui of its template. A new record of the kind
begins with it. Of a kind out of the box it is read from the packs loaded now, and what the person added to such a kind
lies over it (amemo/kind_pages.py).
"""
from __future__ import annotations

import uuid
from collections.abc import Iterator
from dataclasses import dataclass

import psycopg

from . import canon, crystals, packs, team_kinds, vocab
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
    "codes": {"ru": "Шифр", "en": "Code"},
    "edition_of": {"ru": "Редакция чего", "en": "Edition of"},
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


def _ui(rules: templates.Rules, ctx: _Vocab) -> tuple[dict[str, dict], str | None, list[str] | None, dict, dict]:
    """Блок ui по порядку применения шаблонов: поля по path, начальный текст, оформление по каждому ключу отдельно."""
    fields: dict[str, dict] = {}
    style: dict[str, str] = {}
    start: dict[str, str] = {}
    body = widgets = None
    for applied in rules.templates:
        template = ctx.active[applied.rpartition("@")[0]]
        ui = template.get("ui") or {}
        for f in ui.get("fields") or []:
            fields[f["path"]] = f
        start = start_of(template) or start
        body = ui.get("body", body)
        widgets = ui.get("widgets", widgets)
        style.update(ui.get("style") or {})
    return fields, body, widgets, start, style


def _form(ctx: _Vocab, target: str, code: str) -> tuple[list[dict], str, list[str], dict, dict]:
    target = "atom"                                                    # entity — устаревшее имя того же
    rules = templates.rules_for(ctx.active, target, code, families=ctx.families)
    ui, body, widgets, start, style = _ui(rules, ctx)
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
        out.append(_field(key, path, ftype, label=own.get("label") or label or {"ru": "Поле", "en": "Field"},
                          hint=own.get("hint") or hint, required=required, extra=extra))
    return out, body or BODY_DEFAULT, list(widgets or WIDGETS_DEFAULT), start, style


def form(conn: psycopg.Connection, target: str, code: str, *, crystal=None) -> list[dict]:
    """FormField[] вида code (target atom; устаревший entity — то же)."""
    return _form(_vocab(conn, crystal), target, code)[0]


def acting_rules(conn: psycopg.Connection, code: str) -> dict[str, dict]:
    """Rules of the library that act on a kind now, its own and the ones from above: path → rule."""
    ctx = _vocab(conn, library=True)
    return templates.rules_for(ctx.active, "atom", code, families=ctx.families).fields


def _links(ctx: _Vocab, code: str, rels: dict) -> list[dict]:
    """Links the kind requires or recommends (template links.required), one picker each in the record form; a
    link made by a body field (via_field, such as «О чём») is that field already."""
    rules = templates.rules_for(ctx.active, "atom", code, families=ctx.families)
    via = set(ctx.via.values())
    return [{"rel": req["rel"], "label": (rels.get(req["rel"]) or {}).get("label") or {"en": req["rel"]},
             "to_kinds": list(req.get("to_kinds") or []), "required": req.get("severity") != "warning"}
            for req in rules.required_links if req["rel"] not in via]


@dataclass
class _Place:
    """Where a list of kinds comes from: one crystal, or the library."""
    ctx: _Vocab
    kinds: list[tuple]                 # code, понятие, origin
    rels: dict[str, dict]
    home: uuid.UUID | None = None      # an own crystal: there the person adds to the kinds out of the box
    editable: bool = False             # own kinds of the library


def _crystal_place(conn: psycopg.Connection, crystal, homes: list) -> _Place:
    home = crystals.as_id(crystal) if crystal else crystals.main_id(conn)
    return _Place(_vocab(conn, crystal), vocab.rows(conn, "kind", crystal),
                  {code: data for code, data, _ in vocab.rows(conn, "rel", crystal)}, home if home in homes else None)


def _library_places(conn: psycopg.Connection, homes: list) -> Iterator[_Place]:
    """The library of an own computer: own kinds, then the kinds of the main crystal, then of the other own ones. On a
    team server the library itself with the kinds out of the box: a list of one crystal is not shown to the others."""
    ctx = _vocab(conn, library=True)
    kinds = conn.execute("SELECT code, data, origin FROM concept WHERE scheme = 'kind' AND origin <> '@snapshot' "
                         "ORDER BY code").fetchall()
    rels = dict(conn.execute("SELECT code, data FROM concept WHERE scheme = 'rel' "
                             "AND origin <> '@snapshot'").fetchall())
    own = [row for row in kinds if row[2] == "mine"]
    yield _Place(ctx, own, rels, editable=True)
    main = crystals.main_id(conn)
    for home in sorted(homes, key=lambda h: h != main):
        yield _crystal_place(conn, home, homes)
    if not homes:
        box = registry.missing_box(conn, {"concepts": []}) if registry.available(conn) else []
        ctx.families.update((c["code"], c["family"]) for c in box)
        rest = [row for row in kinds if row[2] != "mine"] + [(c["code"], c, "core") for c in box]
        yield _Place(ctx, sorted(rest, key=lambda row: row[0]), rels)


STAMPED = ("label", "description", "form", "body", "widgets", "start", "added")


def views(conn: psycopg.Connection, *, target: str | None = None, code: str | None = None, crystal=None, library=False,
          pages: bool = True) -> list[dict]:
    """TemplateView[] видов (code — один вид), по коду. target — atom; устаревший entity (до 0.3.0) — только виды
    семьи object. library — the list of the settings: own kinds first, each code once (_library_places); it counts the
    records of all own crystals and carries the stamp a save is checked with. pages=False — the kinds out of the box
    without what the person added to them."""
    from . import kind_pages, records, visibility
    from .ontology import own
    homes = own.homes(conn) if registry.available(conn) else []
    whole = library and bool(homes)
    where, params = (("crystal = ANY(%s)", (homes,)) if whole else
                     ("crystal = coalesce(%s, amemo_main_crystal())", (crystal,)))
    counts = {c: (n, away) for c, n, away in conn.execute(
        f"SELECT kind, count(*) FILTER (WHERE {records.in_use_sql('a')}), "
        f"count(*) FILTER (WHERE NOT {records.in_use_sql('a')}) FROM atom a WHERE {where} AND {visibility.sql('a')} "
        "GROUP BY kind", params)}
    shipped = kind_pages.shipped(conn)
    now = _vocab(conn, library=True)               # the packs loaded now: a crystal keeps the core it was made with
    out, seen = [], set()
    for place in (_library_places(conn, homes) if library else [_crystal_place(conn, crystal, homes)]):
        if code in seen:
            break
        over = kind_pages.over(conn, place.home) if pages and place.home else {}
        own_templates = {body["applies_to"]: body for body in place.ctx.active.values()
                         if body["target"] == "atom" and body.get("applies_to")}
        for c, data, origin in place.kinds:
            if c in seen or (code is not None and c != code) or (target == "entity" and data.get("family") != "object"):
                continue
            seen.add(c)
            fields, body, widgets, start, style = _form(place.ctx, "atom", c)
            ours = shipped(data, origin)
            if c in now.families and (origin == "core" or (ours and place.home)):
                start = _form(now, "atom", c)[3]
            page = over.get(c, {}) if ours else {}
            start = {} if c == team_kinds.DEVIATION else page.get("start", start)
            template = own_templates.get(c) or {}
            n, away = counts.get(c, (0, 0))
            view = {
                "code": c, "pack": origin, "label": data["label"], "target": "atom", "applies_to": c,
                "description": template.get("description") or data.get("definition"),
                "family": data.get("family") or vocab.DEFAULT_FAMILY,
                "form": fields, "body": body, "widgets": widgets, "links": _links(place.ctx, c, place.rels),
                **({"style": style} if style else {}),
                **({"start": start} if start else {}),
                # where the person may add properties without owning the kind; a line it has already is not added again
                **({"added": [p for p in page.get("properties", []) if not has_property(fields, p["property"])]}
                   if ours and place.home else {}),
                "editable": place.editable, "records": n, **({"away": away} if whole else {}),
            }
            out.append(view | ({"stamp": canon.content_hash({k: view.get(k) for k in STAMPED})} if library else {}))
    return out


def has_property(form: list[dict], code: str) -> bool:
    paths = (packs.UI_PROPERTY.fullmatch(f["path"]) for f in form)
    return any(m is not None and m.group(2) == code for m in paths)


def templates_of(conn: psycopg.Connection, crystal=None) -> dict[str, dict]:
    """What an agent fills in, by the code of the kind: `start`, the text a new record begins with, and `properties`,
    the lines above it with the place each one is written to. «О чём», «Теги» and «Шифр» are in every kind and are not
    named; a kind with neither has no entry."""
    out = {}
    for view in views(conn, crystal=crystal):
        lines = [{"path": f["path"], "label": f["label"], "type": f["type"],
                  **({"unit": f["unit"]} if f["unit"] else {}), **({"required": True} if f["required"] else {})}
                 for f in view["form"] if f["path"] not in packs.UI_BASE["atom"]]
        lines += [{"path": f"qualifiers[property={p['property']}]", "label": p["label"], "type": "text"}
                  for p in view.get("added", [])]
        entry = {**({"start": view["start"]} if view.get("start") else {}), **({"properties": lines} if lines else {})}
        if entry:
            out[view["code"]] = entry
    return out
