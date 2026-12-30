"""Пакеты домена: словари и шаблоны ядра и расширений.

Ядро — тоже пакет (amemo/packs/core). Другие пакеты — каталоги, перечисленные в настройке AMEMO_PACKS
(через os.pathsep), и пакеты, которые поставил импорт подборки (installed_root: AMEMO_PACKS_HOME или
~/.local/share/amemo/packs, каталог на пакет; пакет с тем же именем из AMEMO_PACKS главнее). Пакет — каталог: pack.yaml (name, version, title, description, license),
vocab/*.yaml (понятия в формате model_v1.Concept), templates/*.yaml (шаблоны model_v1.Template),
skills/*.md (тексты для агентов — раздаёт установщик сервера, здесь не читаются).

Правила совместной загрузки (проверяет load_packs, до записи в базу):
- пакет не переопределяет код ядра;
- один код в одной схеме не задаётся двумя пакетами по-разному (и одинаково тоже — иначе непонятно,
  чьё понятие удалять при исчезновении кода из пакета);
- один пакет не встречается дважды;
- requires пакета (имя → диапазон версий, packaging.SpecifierSet) выполнены, циклов нет; пакеты идут
  в топологическом порядке — ядро первым, зависимость раньше зависимого;
- broader понятия ведёт на код той же схемы в загружаемых пакетах.

Шаблоны любого пакета проверяются там же (спецификация подпроекта 3, разд. 3.6), ошибка называет файл шаблона:
- один code шаблона — не больше чем в одном пакете, одна пара (target, applies_to) — не больше чем у одного шаблона;
- код applies_to есть в словаре загружаемых пакетов (kind или rel — по target);
- extends ведёт на шаблон того же target, наследование без циклов;
- пути правил ведут на настоящие поля схемы (check_path), коды selector_types, kinds, links — из словарей;
- ключи блока ui.fields — пути правил шаблона, его предков по extends и интерфейсов его target, поля, которые
  форма показывает всегда (UI_BASE), или величина content.values[property=X] / qualifiers[property=X] из словаря
  property (_check_ui); required в ui.fields — только у величины; блок ui бывает только у atom. Ключи и значения
  ui.style проверяет сама модель Template при чтении файла.

Старый формат пакета читается как новый (спецификация objects-as-atoms, разд. 4.1): vocab/entity_class.yaml — виды
kind семьи object, пары видов связей — atom>atom; шаблон target entity проверяется как шаблон атома, расширяющий
object (check.templates.normalize), entity_classes — как kinds, to_classes — как to_kinds. Дайджест пакета считается
по файлам, а шаблон хранится в базе как в файле: body_hash загруженных версий не меняется.

Дайджест пакета (pack_digest) — только то, что попадает в базу: pack.yaml, vocab/*.yaml, templates/*.yaml. Тексты
skills/ в него не входят: их правка не требует новой версии пакета. До 0.1.0a17 дайджест считался и по .md
(legacy_digest) — такие строки таблицы pack принимаются и переписываются (db.load_vocab, bundle._check_packs).
Правка словаря или шаблона без новой версии пакета — отказ загрузки у каждой уже установленной базы: поднимите
version в pack.yaml (amemo/packs/README.md).

Служебные перечни (Status, Rank, ValueState, SourceRole, Visibility) остаются закрытыми
перечислениями amemo/schema/amemo_v1.yaml и грузятся в concept с origin='schema' — как раньше.
Семья family (source, work или object) задаётся только у видов атома (scheme kind); вид без неё — work (amemo/vocab.py).
Опечатка в аннотации или в файле словаря — ошибка с указанием места.
"""
from __future__ import annotations

import functools
import hashlib
import json
import logging
import os
import re
from dataclasses import dataclass
from pathlib import Path

import yaml
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import InvalidVersion, Version

from .model_v1 import Concept, Template

SCHEMA_FILE = Path(__file__).with_name("schema") / "amemo_v1.yaml"
CORE_PACK = Path(__file__).with_name("packs") / "core"
# виды командного кристалла (отклонение) — поставляются рядом с ядром (спецификация 2026-12-14-amemo-team-work-design)
TEAM_PACK = Path(__file__).with_name("packs") / "team"
SHIPPED = ("core", "team")

# закрытые служебные перечисления схемы → схемы понятий в базе
SERVICE = {
    "Status": "status",
    "Rank": "rank",
    "ValueState": "value_state",
    "SourceRole": "source_role",
    "Visibility": "visibility",
}
# допустимые аннотации значений служебных перечислений; любая другая — опечатка
ANNOTATIONS = {"label_ru", "label_en", "definition_ru", "definition_en", "inverse_label_ru", "inverse_label_en"}
# тело записи, от которого идут пути правил шаблона, и схема понятий, из которой берётся applies_to
ROOTS = {"atom": "AtomPayload", "entity": "AtomPayload", "link": "LinkPayload"}
APPLIES_TO = {"atom": "kind", "entity": "kind", "link": "rel"}
# поля, которые форма вида показывает всегда (amemo/forms.py): их подписи ui.fields может задать без правила
UI_BASE = {"atom": ("about", "tags", "codes")}
# путь величины в ui.fields: список тела записи и код property
UI_PROPERTY = re.compile(r"(content\.values|qualifiers)\[property=([a-z][a-z0-9_]*)\]")


class PackError(ValueError):
    pass


@dataclass
class Pack:
    name: str
    version: str
    path: Path
    concepts: list[Concept]
    templates: list[Template]
    digest: str                       # sha256 pack.yaml, vocab/*.yaml и templates/*.yaml (pack_digest) — без skills/
    template_files: dict[str, Path]   # code шаблона → его файл: ошибки согласованности называют файл
    requires: dict[str, str]          # имя пакета → диапазон версий (packaging.SpecifierSet)
    legacy_digest: str = ""           # дайджест прежнего вида (.yaml и .md, до 0.1.0a17) — сверка старых строк pack


def _read(path: Path):
    try:
        return yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as e:
        raise PackError(f"{path}: YAML error: {e}") from e


def _text(ann: dict, key: str) -> dict | None:
    if not ann.get(f"{key}_ru"):
        return None
    return {"ru": ann[f"{key}_ru"], **({"en": ann[f"{key}_en"]} if ann.get(f"{key}_en") else {})}


def service_concepts() -> list[Concept]:
    """Понятия закрытых служебных перечислений схемы (статусы, роли источников и т. п.)."""
    enums = _read(SCHEMA_FILE)["enums"]
    out = []
    for enum_name, scheme in SERVICE.items():
        for code, pv in enums[enum_name]["permissible_values"].items():
            ann = (pv or {}).get("annotations") or {}
            where = f"{SCHEMA_FILE.name}: {enum_name}.{code}"
            unknown = set(ann) - ANNOTATIONS
            if unknown:
                raise PackError(f"{where}: unknown annotations {sorted(unknown)}")
            data = {"scheme": scheme, "code": code, "label": _text(ann, "label"),
                    "definition": _text(ann, "definition"), "inverse_label": _text(ann, "inverse_label")}
            try:
                out.append(Concept.model_validate(data, strict=True))
            except ValueError as e:
                raise PackError(f"{where}: {e}") from e
    return out


@functools.lru_cache(maxsize=None)
def _classes(schema_file: Path) -> dict:
    return _read(schema_file)["classes"]


def schema_classes() -> frozenset[str]:
    """Имена классов схемы v1: поле с таким range — составное (Scope, Content, LangString…), а не значение."""
    return frozenset(_classes(SCHEMA_FILE))


def field_attrs(class_name: str) -> dict:
    """Поля класса схемы вместе с полями предков (is_a); поле потомка важнее."""
    classes = _classes(SCHEMA_FILE)
    cls, attrs = classes[class_name], {}
    while True:
        attrs = {**(cls.get("attributes") or {}), **attrs}
        if "is_a" not in cls:
            return attrs
        cls = classes[cls["is_a"]]


def check_path(path: str, target: str) -> dict:
    """Пройти путь правила шаблона по полям LinkML от тела записи target; вернуть описание последнего поля.

    [] — «каждый элемент списка, дальше вглубь»: стоит у промежуточных списков (sources[].edition)
    и не ставится у последнего поля — правило тогда относится ко всему списку (sources[].selectors).
    Ошибка — PackError без файла: файл добавляет вызывающий."""
    classes, class_name, field = _classes(SCHEMA_FILE), ROOTS[target], None
    segments = path.split(".")
    slot: dict = {}
    for i, segment in enumerate(segments):
        name, each = segment.removesuffix("[]"), segment.endswith("[]")
        if class_name not in classes:
            raise PackError(f"{path}: the field {field} is {class_name}, not a class; the path cannot go further")
        attrs = field_attrs(class_name)
        if name not in attrs:
            raise PackError(f"{path}: {class_name} has no field {name}")
        slot = attrs[name] or {}
        if i == len(segments) - 1:
            if each:
                raise PackError(f"{path}: [] is not needed at the last field — the rule covers the whole list")
        elif each != bool(slot.get("multivalued")):
            raise PackError(f"{path}: [] goes exactly at intermediate lists, and {name} "
                            f"{'is a list' if slot.get('multivalued') else 'is not a list'}")
        class_name, field = slot.get("range", "string"), name
    return slot


def _check_template(t: Template, file: Path, by_code: dict[str, Template], codes: dict[str, set[str]],
                    properties: dict[str, str | None]) -> None:
    """Шаблон по отдельности: applies_to, extends, пути и коды правил полей, связей и параметров профиля.

    properties — код величины → её единица: умолчание профиля должно переводиться в единицу величины,
    иначе карточка покажет число, которое не с чем сравнить."""
    target = t.target
    if t.abstract and t.applies_to:
        raise PackError(f"{file}: abstract — a template without applies_to")
    if t.applies_to and t.applies_to not in codes.get(APPLIES_TO[target], set()):
        raise PackError(f"{file}: applies_to {t.applies_to} — not in the {APPLIES_TO[target]} vocabulary of the loaded packs")
    for parent in t.extends or []:
        if parent not in by_code:
            raise PackError(f"{file}: extends: no template {parent}")
        if by_code[parent].target != t.target:
            raise PackError(f"{file}: extends: {parent} is a template for {by_code[parent].target}, not for {target}")

    def unknown(scheme: str, values) -> list[str]:
        return [v for v in values or [] if v not in codes.get(scheme, set())]

    for rule in t.fields or []:
        try:
            check_path(rule.path, target)
        except PackError as e:
            raise PackError(f"{file}: {e}") from e
        for attr, scheme in (("selector_types", "selector_type"), ("kinds", "kind")):
            if bad := unknown(scheme, getattr(rule, attr)):
                raise PackError(f"{file}: {rule.path}: {attr} {bad} — not in the {scheme} vocabulary of the loaded packs")
    links = t.links
    if links is not None:
        rels = list(links.allowed or []) + [req.rel for req in links.required or []]
        if bad := unknown("rel", rels):
            raise PackError(f"{file}: links: link types {bad} — not in the rel vocabulary of the loaded packs")
        for req in links.required or []:
            if bad := unknown("kind", req.to_kinds):
                raise PackError(f"{file}: links: {req.rel}: to_kinds {bad} — not in the kind vocabulary")
    _check_parameters(t, file, codes, properties)
    _check_ui(t, file, by_code, codes)


def _rule_paths(t: Template, by_code: dict[str, Template]) -> set[str]:
    """Пути правил, действующих на запись шаблона: свои, предков по extends и интерфейсов того же target."""
    paths: set[str] = set()
    seen: set[str] = set()

    def collect(code: str) -> None:
        if code in seen or code not in by_code:     # цикл и неизвестный extends отвергают другие проверки
            return
        seen.add(code)
        for parent in by_code[code].extends or []:
            collect(parent)
        paths.update(rule.path for rule in by_code[code].fields or [])

    collect(t.code)
    for code, other in by_code.items():
        if other.target == t.target and not other.applies_to and not other.abstract:
            collect(code)
    return paths


def _check_ui(t: Template, file: Path, by_code: dict[str, Template], codes: dict[str, set[str]]) -> None:
    """Блок ui: только у atom; путь поля — правило, поле формы или величина словаря; без повторов."""
    if t.ui is None:
        return
    if t.target not in UI_BASE:
        raise PackError(f"{file}: ui — only for templates of atom, not {t.target}")
    allowed = _rule_paths(t, by_code) | set(UI_BASE[t.target])
    seen: set[str] = set()
    for field in t.ui.fields or []:
        where = f"{file}: template {t.code}: ui.fields: {field.path}"
        if field.path in seen:
            raise PackError(f"{where} — the path repeats")
        seen.add(field.path)
        prop = UI_PROPERTY.fullmatch(field.path)
        if prop is not None:
            if t.target != "atom":
                raise PackError(f"{where} — only the body of an atom has properties")
            if prop.group(2) not in codes.get("property", set()):
                raise PackError(f"{where} — property {prop.group(2)} is not in the property vocabulary of the loaded packs")
        elif field.path not in allowed:
            raise PackError(f"{where} — no rule with this path in the template, its ancestors or interfaces")
        elif field.required is not None:
            raise PackError(f"{where} — required in ui is only for a property: whether a field is required is set by its rule")


def _check_parameters(t: Template, file: Path, codes: dict[str, set[str]], properties: dict[str, str | None]) -> None:
    """Раздел parameters: профиль величин бывает у шаблонов записей (не связей), величина и origin — из словарей,
    умолчание — в UCUM."""
    params = t.parameters or []
    if params and t.target == "link":
        raise PackError(f"{file}: parameters — only for atom templates")
    seen: set[str] = set()
    for rule in params:
        where = f"{file}: parameters: {rule.property}"
        if rule.property in seen:                # сведение идёт по property: повтор в одном шаблоне — двусмысленность
            raise PackError(f"{file}: parameters: property {rule.property} repeats")
        seen.add(rule.property)
        if rule.property not in codes.get("property", set()):
            raise PackError(f"{file}: parameters: property {rule.property} — not in the property vocabulary of the loaded packs")
        if rule.origin and rule.origin not in codes.get("parameter_origin", set()):
            raise PackError(f"{where}: origin {rule.origin} — not in the parameter_origin vocabulary of the loaded packs")
        default = rule.default
        if default is not None and default.unit is not None:
            from .check import units             # локальный импорт: units тянет pint, загрузке без умолчаний он не нужен
            if not units.is_ucum(default.unit):
                raise PackError(f"{where}: default.unit {default.unit} — not a UCUM code")
            prop_unit = properties.get(rule.property)
            if prop_unit and units.convert(1.0, default.unit, prop_unit) is None:
                raise PackError(f"{where}: default.unit {default.unit} does not convert to {prop_unit}")


def as_atom_templates(parsed: list[Template]) -> list[Template]:
    """Шаблоны пакета в новом формате (check.templates.normalize): target entity — шаблон атома, расширяющий object."""
    from .check import templates as rules          # check импортирует packs: локальный импорт
    bodies = rules.normalize({t.code: t.model_dump(mode="json", exclude_none=True) for t in parsed})
    return [Template.model_validate({k: v for k, v in bodies[t.code].items() if k != rules.OBJECT_INTERFACE})
            for t in parsed]


def _as_kind(scheme: str, raw: dict) -> tuple[str, dict]:
    """Понятие старого пакета в новом формате: класс сущности — вид семьи object; пары видов связей — atom>atom."""
    if scheme == "entity_class":
        scheme, raw = "kind", {**raw, "family": raw.get("family") or "object"}
    if isinstance(raw.get("pairs"), list) and raw["pairs"]:
        raw = {**raw, "pairs": ["atom>atom"]}
    return scheme, raw


def _check_templates(packs: list[Pack]) -> None:
    """Шаблоны всех загружаемых пакетов вместе: коды и пары не повторяются, ссылки ведут на настоящее."""
    codes: dict[str, set[str]] = {}
    for p in packs:
        for c in p.concepts:
            codes.setdefault(c.scheme, set()).add(c.code)
    properties = {c.code: c.unit for p in packs for c in p.concepts if c.scheme == "property"}
    by_code: dict[str, Template] = {}
    files: dict[str, Path] = {}
    owner: dict[str, str] = {}
    pairs: dict[tuple[str, str], str] = {}
    for p in packs:
        for t in as_atom_templates(p.templates):
            file = p.template_files[t.code]
            if t.code in by_code:
                raise PackError(f"{file}: the template {t.code} is already defined by the pack {owner[t.code]} ({files[t.code]})")
            if t.applies_to:
                pair = (t.target, t.applies_to)
                if pair in pairs:
                    raise PackError(f"{file}: a template for {pair[0]} {pair[1]} is already defined by {pairs[pair]} "
                                    f"({files[pairs[pair]]})")
                pairs[pair] = t.code
            by_code[t.code], files[t.code], owner[t.code] = t, file, p.name
    for code, t in by_code.items():
        _check_template(t, files[code], by_code, codes, properties)

    done: set[str] = set()

    def walk(code: str, chain: tuple[str, ...]) -> None:
        if code in done:
            return
        for parent in by_code[code].extends or []:
            if parent in chain + (code,):
                loop = chain[chain.index(parent):] if parent in chain else ()
                raise PackError(f"{files[code]}: a cycle in extends: {' → '.join(loop + (code, parent))}")
            walk(parent, chain + (code,))
        done.add(code)

    for code in by_code:
        walk(code, ())


def _hash_files(path: Path, files) -> str:
    """sha256 файлов: путь, NUL, содержимое, NUL — по порядку частей пути.

    Одинаков на любой ОС и при любых концах строк: CRLF считается как LF (git в Windows с core.autocrlf=true
    переписывает файлы при клонировании), а порядок — по частям пути, как PurePosixPath (WindowsPath сравнивает без
    учёта регистра)."""
    digest = hashlib.sha256()
    for file in sorted(files, key=lambda p: p.relative_to(path).parts):
        digest.update(file.relative_to(path).as_posix().encode("utf-8"))
        digest.update(b"\0")
        digest.update(file.read_bytes().replace(b"\r\n", b"\n"))
        digest.update(b"\0")
    return digest.hexdigest()


def pack_files(path: Path) -> list[Path]:
    """Файлы пакета, которые load_pack читает в базу: pack.yaml, vocab/*.yaml, templates/*.yaml."""
    path = Path(path)
    files = [path / "pack.yaml"] if (path / "pack.yaml").is_file() else []
    for part in ("vocab", "templates"):
        if (path / part).is_dir():
            files += [f for f in (path / part).glob("*.yaml") if f.is_file()]
    return files


def pack_digest(path: Path) -> str:
    """Дайджест того, что пакет пишет в базу (pack_files). Тексты skills/ и прочие файлы в него не входят: их правка
    не меняет дайджест и не требует новой версии. Правка pack.yaml, словаря или шаблона — меняет: при той же
    version уже установленная база откажется загружать пакет, поэтому такая правка поднимает version."""
    path = Path(path)
    return _hash_files(path, pack_files(path))


def legacy_digest(path: Path) -> str:
    """Дайджест прежнего вида (до 0.1.0a17): все файлы .yaml и .md пакета, вместе со skills/*.md. Им записаны строки
    pack в базах прежних версий и digest пакетов в подборках прежних версий; новые строки его не получают."""
    path = Path(path)
    return _hash_files(path, [p for p in path.rglob("*") if p.is_file() and p.suffix in (".yaml", ".md")])


# Дайджесты прежнего вида, с которыми выпуски ставили пакет, по (имя, версия, дайджест нового вида): в базу эти выпуски
# писали то же, что пакет сейчас, а различались только тексты skills/ (core 2.0.0 в 0.1.0a14, 0.1.0a15, 0.1.0a16).
# Пересчитать их из нынешних файлов нельзя — тексты навыков уже другие, поэтому они записаны здесь. Ключ включает
# дайджест нового вида: правка словаря или шаблона ядра без новой версии снимает это разрешение, и отказ остаётся.
SHIPPED_LEGACY: dict[tuple[str, str, str], frozenset[str]] = {
    ("core", "2.0.0", "cc102e3a72810e4d986978d2d5ccdfc136bc3430a96cb4ac601346566063c7b9"): frozenset({
        "99e76cb96c50c0fcb6ee7c292cc8b0bb82dfcc715ec052dea99bb5eb07fdb72d",    # v0.1.0a14
        "0266d89f66b8ed356d3e524d38248563f8be61d7873c72656d6fedbb493a756e",    # v0.1.0a15
        "251eaad01f78e203c721018db69aa28ff0a83eac1066c25715227c46a96982dd",    # v0.1.0a16
    }),
}


# Ядро, в котором против выпуска коды те же, а поменялись слова или правило шаблона (patch, packs/README.md):
# (имя, версия) → версия и дайджест выпуска с теми же кодами. Подборка и схема кристалла называют его: иначе прежний
# amemo отказался бы от них.
SAME_CODES: dict[tuple[str, str], tuple[str, str]] = {
    ("core", "2.2.3"): ("2.2.0", "531c779624f34b7e318537f4cb581fb4156553b2ee3c5a39ee7191412cc86344"),    # v0.1.0a19
    ("team", "1.0.1"): ("1.0.0", "216c2c59f9c6a0aeb544418001578d2d15ba23ca78f409927fbb9753463e22f1"),    # v0.1.0a19
}


def as_released(row: dict) -> dict:
    """Строка пакета для подборки: пакет с новыми словами называет выпуск, коды которого он повторяет."""
    version, digest = SAME_CODES.get((row["name"], row["version"]), (row["version"], row["digest"]))
    return {**row, "version": version, "digest": digest}


def same_content(pack: Pack, stored: str) -> bool:
    """Дайджест из базы (строка pack) или из манифеста подборки — то же содержимое, что у пакета: дайджест нового вида,
    дайджест прежнего вида тех же файлов или дайджест, с которым этот же пакет ставил прежний выпуск (SHIPPED_LEGACY)."""
    return stored in {pack.digest, pack.legacy_digest} or \
        stored in SHIPPED_LEGACY.get((pack.name, pack.version, pack.digest), frozenset())


def load_pack(path: Path) -> Pack:
    """Пакет из каталога: манифест, понятия и шаблоны в строгой проверке, digest содержимого (и прежнего вида)."""
    path = Path(path)
    manifest = _read(path / "pack.yaml")
    if not isinstance(manifest, dict) or not manifest.get("name") or not manifest.get("version"):
        raise PackError(f"{path / 'pack.yaml'}: name and version are required")
    name, version = str(manifest["name"]), str(manifest["version"])
    requires = manifest.get("requires") or {}
    if not isinstance(requires, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in requires.items()):
        raise PackError(f"{path / 'pack.yaml'}: requires: a mapping name → version range is expected")
    for dep, spec in requires.items():
        try:
            SpecifierSet(spec)
        except InvalidSpecifier as e:
            raise PackError(f"{path / 'pack.yaml'}: requires: {dep}: {e}") from e

    concepts = []
    for file in sorted((path / "vocab").glob("*.yaml")) if (path / "vocab").is_dir() else []:
        data = _read(file)
        if not isinstance(data, dict) or not data.get("scheme") or not data.get("concepts"):
            raise PackError(f"{file}: scheme and a non-empty list of concepts are required")
        for c in data["concepts"]:
            code = c.get("code", "?") if isinstance(c, dict) else "?"
            scheme, c = _as_kind(data["scheme"], c) if isinstance(c, dict) else (data["scheme"], c)
            try:
                # строгая проверка JSON, как у шаблонов: перечисления (family, status) принимаются строками
                concept = Concept.model_validate_json(
                    json.dumps({"scheme": scheme, **c}, ensure_ascii=False), strict=True)
            except (TypeError, ValueError) as e:
                raise PackError(f"{file}: {code}: {e}") from e
            if concept.family is not None and concept.scheme != "kind":
                raise PackError(f"{file}: {code}: only an atom kind (scheme kind) has a family, "
                                f"not {concept.scheme}")
            concepts.append(concept)

    templates, template_files = [], {}
    for file in sorted((path / "templates").glob("*.yaml")) if (path / "templates").is_dir() else []:
        try:
            # строгая проверка JSON — как у входа сервера: строки-перечисления принимаются, "no" вместо true — нет
            t = Template.model_validate_json(json.dumps(_read(file), ensure_ascii=False), strict=True)
        except ValueError as e:
            raise PackError(f"{file}: {e}") from e
        if t.code in template_files:
            raise PackError(f"{file}: the template {t.code} is already defined in {template_files[t.code].name}")
        templates.append(t)
        template_files[t.code] = file

    return Pack(name=name, version=version, path=path, concepts=concepts, templates=templates,
                digest=pack_digest(path), template_files=template_files, requires=requires,
                legacy_digest=legacy_digest(path))


def _ordered(packs: list[Pack]) -> list[Pack]:
    """Ядро первым, дальше — топологический порядок по requires; версии проверены; цикл — ошибка с цепочкой."""
    by_name = {p.name: p for p in packs}
    if "core" not in by_name:
        raise PackError("the core (the pack core) is required")
    for p in packs:
        for dep, spec in p.requires.items():
            if dep not in by_name:
                raise PackError(f"the pack {p.name} requires {dep} {spec}, which is not being loaded")
            try:
                have = Version(by_name[dep].version)
            except InvalidVersion as e:
                raise PackError(f"pack {dep}: the version {by_name[dep].version!r} is not semver") from e
            # предварительные версии (2.0.0rc1) тоже подходят под диапазон: иначе >=1.0 их бы не принял
            if not SpecifierSet(spec).contains(have, prereleases=True):
                raise PackError(f"the pack {p.name} requires {dep} {spec}, {by_name[dep].version} is loaded")
    order: list[Pack] = []
    done: set[str] = set()

    def visit(name: str, chain: tuple[str, ...]) -> None:
        if name in done:
            return
        if name in chain:
            loop = chain[chain.index(name):] + (name,)
            raise PackError(f"a cycle in requires: {' → '.join(loop)}")
        for dep in sorted(by_name[name].requires):
            visit(dep, chain + (name,))
        done.add(name)
        order.append(by_name[name])

    visit("core", ())
    for name in sorted(by_name):
        visit(name, ())
    return order


def _check_broader(packs: list[Pack]) -> None:
    """broader ведёт на код той же схемы — в своём пакете, ядре или другом загружаемом пакете."""
    codes: dict[str, set[str]] = {}
    for p in packs:
        for c in p.concepts:
            codes.setdefault(c.scheme, set()).add(c.code)
    for p in packs:
        for c in p.concepts:
            if c.broader and c.broader not in codes.get(c.scheme, set()):
                raise PackError(f"pack {p.name}: {c.scheme}.{c.code}: broader {c.broader} — "
                                f"not in the {c.scheme} vocabulary of the loaded packs")


def installed_root(env=None) -> Path:
    """Каталог пакетов, которые поставил импорт подборки (bundle.install_packs): AMEMO_PACKS_HOME или
    ~/.local/share/amemo/packs — рядом с хранилищем копий и языковыми данными OCR."""
    from . import portable

    env = os.environ if env is None else env
    if env.get("AMEMO_PACKS_HOME", "").strip():
        return Path(env["AMEMO_PACKS_HOME"].strip()).expanduser()
    return portable.home(env) / ".local" / "share" / "amemo" / "packs"


def manifest_name(path: Path) -> str | None:
    """Имя пакета из pack.yaml без полной загрузки; нет файла или он кривой — None."""
    try:
        data = yaml.safe_load((Path(path) / "pack.yaml").read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError):
        return None
    name = data.get("name") if isinstance(data, dict) else None
    return name if isinstance(name, str) else None


def discover() -> list[Path]:
    """Ядро, пакет team, каталоги из AMEMO_PACKS и поставленные импортом пакеты (installed_root), кроме тех, чьё имя
    уже задали AMEMO_PACKS: явная настройка главнее (и пакета team тоже)."""
    extra = [Path(p) for p in os.environ.get("AMEMO_PACKS", "").split(os.pathsep) if p]
    named = {n for n in (manifest_name(p) for p in extra) if n}
    taken = {"core", *named}
    root = installed_root()
    installed = []
    if root.is_dir():
        for d in sorted(root.iterdir()):
            name = manifest_name(d) if d.is_dir() and not d.name.startswith(".") else None
            if name and name == d.name and name not in taken:
                installed.append(d)
                named.add(name)
    # поставленный пакет пользователя с именем team главнее поставляемого (как AMEMO_PACKS)
    return [CORE_PACK, *([] if "team" in named else [TEAM_PACK]), *extra, *installed]


def _yields(team: Pack, others: list[Pack], reserved: frozenset[str]) -> bool:
    """Поставляемый пакет team уступает: вид, шаблон или пара шаблона, которые он вводит, уже есть у пакета
    пользователя или у своих видов базы (reserved) — иначе база не подготовилась бы после обновления."""
    kinds = {c.code for c in team.concepts if c.scheme == "kind"}
    codes = {t.code for t in team.templates} | {t.applies_to for t in team.templates if t.applies_to}
    for p in others:
        if p.name == "core":
            continue
        if kinds & {c.code for c in p.concepts if c.scheme == "kind"}:
            return True
        if codes & ({t.code for t in p.templates} | {t.applies_to for t in p.templates if t.applies_to}):
            return True
    return bool((kinds | codes) & reserved)


def load_packs(paths: list[Path] | None = None, *, reserved: frozenset[str] = frozenset()) -> list[Pack]:
    """Пакеты для загрузки в базу; все проверки согласованности — здесь, с местом ошибки. reserved — коды своих видов
    базы (packs/mine): поставляемый пакет team, который ввёл бы такой же код, не загружается."""
    packs = [load_pack(p) for p in (discover() if paths is None else paths)]
    shipped = [p for p in packs if p.path == TEAM_PACK]
    if shipped and _yields(shipped[0], [p for p in packs if p.path != TEAM_PACK], reserved):
        logging.getLogger("amemo.packs").warning(
            "the shipped pack team is not loaded: a pack of this installation or an own kind already defines "
            "the kind or template deviation")
        packs = [p for p in packs if p.path != TEAM_PACK]
    if not any(p.name == "core" for p in packs):
        raise PackError("the core (the pack core) is required")
    seen_packs = set()
    for p in packs:
        if p.name in seen_packs:
            raise PackError(f"pack {p.name}: occurs twice ({p.path})")
        seen_packs.add(p.name)
    packs = _ordered(packs)

    core = next(p for p in packs if p.name == "core")
    core_codes = {(c.scheme, c.code) for c in core.concepts}
    owners: dict[tuple[str, str], str] = {}
    for p in packs:
        if p.name == "core":
            continue
        for c in p.concepts:
            key = (c.scheme, c.code)
            if key in core_codes:
                raise PackError(f"pack {p.name}: {c.scheme}.{c.code} — redefines a code of the core")
            if key in owners:
                raise PackError(f"pack {p.name}: {c.scheme}.{c.code} — the code is already defined by the pack {owners[key]}")
            owners[key] = p.name
    _check_broader(packs)
    _check_templates(packs)
    return packs
