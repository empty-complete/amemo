"""Действующие шаблоны и их сведение для одной записи (спецификация подпроекта 3, разд. 3.2).

Набор шаблонов записи: все интерфейсы её target (applies_to пуст) по возрастанию кода, затем шаблон её кода.
Каждый шаблон раскрывается: сначала его extends слева направо (рекурсивно), затем собственные правила; шаблон,
уже применённый в этом наборе, второй раз не применяется. Правило, применённое позже, заменяет прежнее с тем же
path — так потомок заменяет предка, а из двух несвязанных интерфейсов действует тот, чей код больше.
Правила профиля (parameters) сводятся так же, по property; порядок — предки, затем свои (спецификация 3c).

Циклов, чужих target и ссылок на несуществующие шаблоны здесь нет: их отвергает packs.load_packs до записи в базу,
а template_active переписывается только из проверенных пакетов.
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Rules:
    templates: tuple[str, ...]                 # code@version в порядке применения
    fields: dict[str, dict]                    # path → правило FieldRule (json), сведённое по path
    allowed: frozenset[str] | None             # None — исходящие связи не ограничены
    required_links: tuple[dict, ...]           # RequiredLink (json), сведённые по rel
    high_risk: frozenset[str]
    # чьё правило действует — замечание называет шаблон: path → code@version, rel обязательной связи → code@version
    field_origins: dict[str, str] = field(default_factory=dict)
    link_origins: dict[str, str] = field(default_factory=dict)
    # профиль величин вида: ParameterRule (json), сведённые по property; property → code@version
    parameters: tuple[dict, ...] = ()
    parameter_origins: dict[str, str] = field(default_factory=dict)
    # правило high_risk → коды шаблонов, которые его задали: своё «всегда» человека отличается от правил ядра
    risk_origins: dict[str, tuple[str, ...]] = field(default_factory=dict)


def active(conn, crystal=None) -> dict[str, dict]:
    """code → тело шаблона (с version) из template_active ⋈ template, в новом формате (normalize): шаблон класса
    сущности — шаблон атома, расширяющий object."""
    from ..ontology import registry
    if registry.available(conn):
        _, bodies, _ = registry.definitions(conn, crystal)
        return normalize(bodies)
    return library(conn)


def library(conn):
    rows = conn.execute("SELECT t.code, t.body FROM template_active a "
                        "JOIN template t ON t.code = a.code AND t.version = a.version ORDER BY t.code").fetchall()
    return normalize({code: body for code, body in rows})


OBJECT_INTERFACE = "object_interface"      # метка normalize, не поле схемы: packs.as_atom_templates её снимает


def normalize(bodies: dict[str, dict]) -> dict[str, dict]:
    """Старый формат шаблона читается как новый (спецификация objects-as-atoms, разд. 4.1): target entity —
    шаблон атома, расширяющий object; entity_classes — kinds, to_classes — to_kinds. Интерфейс старого формата
    (target entity без applies_to) действует только на виды семьи object (метка OBJECT_INTERFACE). Тело в таблице
    template не меняется: body_hash загруженных версий тот же."""
    out = {}
    for code, body in bodies.items():
        body = dict(body)
        if body.get("target") == "entity":
            body["target"] = "atom"
            if not body.get("applies_to"):
                # интерфейс: object не наследует — иначе object применился бы раньше has_label и has_source, и они
                # вернули бы обязательность пояснения и источника; object даёт шаблон вида (или запасной путь ниже)
                body[OBJECT_INTERFACE] = True
            elif code != "object":
                body["extends"] = ["object", *[e for e in body.get("extends") or [] if e != "object"]]
        if body.get("fields"):
            body["fields"] = [{**{k: v for k, v in r.items() if k != "entity_classes"},
                               **({"kinds": r["entity_classes"]} if r.get("entity_classes") and not r.get("kinds")
                                  else {})}
                              for r in body["fields"]]
        links = body.get("links") or {}
        if links.get("required"):
            body["links"] = {**links, "required": [
                {**{k: v for k, v in r.items() if k != "to_classes"},
                 **({"to_kinds": r["to_classes"]} if r.get("to_classes") and not r.get("to_kinds") else {})}
                for r in links["required"]]}
        out[code] = body
    return out


def body_rule_above(active: dict[str, dict], code: str) -> bool:
    """A template this one extends, or an interface of its target, has a rule for the text of a record (`body`): an own
    rule for `body` would take its place whole."""
    active = normalize(active)
    target = active[code]["target"]
    queue = [*(active[code].get("extends") or []),
             *(n for n, t in active.items() if t["target"] == target and not t.get("applies_to")
               and not t.get("abstract"))]
    seen = {code}
    while queue:
        name = queue.pop()
        if name in seen or name not in active:
            continue
        seen.add(name)
        if any(rule["path"] == "body" for rule in active[name].get("fields") or []):
            return True
        queue += active[name].get("extends") or []
    return False


def rules_for(active: dict[str, dict], target: str, code: str, *, families: dict[str, str] | None = None) -> Rules:
    """Интерфейсы target по возрастанию кода (абстрактные шаблоны — не интерфейсы), затем шаблон applies_to = code;
    вид семьи object без своего шаблона берёт шаблон object (спецификация objects-as-atoms, разд. 2.2); extends —
    слева направо."""
    order: list[str] = []
    seen: set[str] = set()

    def apply(name: str) -> None:
        if name in seen:                       # отметка до раскрытия: повтор в цепочке не применяется второй раз
            return
        seen.add(name)
        for parent in active[name].get("extends") or []:
            apply(parent)
        order.append(name)

    of_target = {name: t for name, t in active.items() if t["target"] == target}
    is_object = (families or {}).get(code) == "object"
    for name in sorted(n for n, t in of_target.items() if not t.get("applies_to") and not t.get("abstract")
                       and (is_object or not t.get(OBJECT_INTERFACE))):
        apply(name)
    own = next((name for name, t in of_target.items() if t.get("applies_to") == code), None)
    if own is None and is_object and "object" in of_target:
        own = "object"
    if own is not None:
        apply(own)

    fields: dict[str, dict] = {}
    required: dict[str, dict] = {}
    field_origins: dict[str, str] = {}
    link_origins: dict[str, str] = {}
    params: dict[str, dict] = {}               # dict хранит место первого появления: правило потомка встаёт на место предка
    parameter_origins: dict[str, str] = {}
    allowed: frozenset[str] | None = None
    risk_origins: dict[str, tuple[str, ...]] = {}
    for name in order:
        t = active[name]
        applied = f"{name}@{t['version']}"
        for rule in t.get("fields") or []:
            fields[rule["path"]] = dict(rule)
            field_origins[rule["path"]] = applied
        links = t.get("links") or {}
        if links.get("allowed") is not None:
            allowed = frozenset(links["allowed"])
        for req in links.get("required") or []:
            required[req["rel"]] = dict(req)
            link_origins[req["rel"]] = applied
        for rule in dict.fromkeys(t.get("high_risk") or []):
            risk_origins[rule] = (*risk_origins.get(rule, ()), name)
        for rule in t.get("parameters") or []:
            params[rule["property"]] = dict(rule)
            parameter_origins[rule["property"]] = applied
    return Rules(templates=tuple(f"{name}@{active[name]['version']}" for name in order), fields=fields,
                 allowed=allowed, required_links=tuple(required.values()), high_risk=frozenset(risk_origins),
                 field_origins=field_origins, link_origins=link_origins,
                 parameters=tuple(params.values()), parameter_origins=parameter_origins,
                 risk_origins=risk_origins)
