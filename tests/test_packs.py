"""Пакеты домена: ядро как пакет, расширение пакетом-примером, ошибки загрузки, таблица pack.

Обе половины каждого правила: код ядра принимается, чужой отклоняется (RecordError и внешний ключ);
пакет-пример добавляет коды; конфликты и исчезновение кодов — ошибки с местом."""
import shutil
from collections import Counter
from pathlib import Path

import psycopg
import pytest
import yaml

from amemo import db, packs, records
from amemo.ids import uuid7
from amemo.records import Item
from v1_support import json_errors

AGENT = "model:claude"
EXAMPLE = Path(__file__).with_name("packs") / "example"


def _pack(tmp_path, name, scheme="kind", code="idea", definition="Мысль."):
    """Минимальный пакет с одним понятием."""
    (tmp_path / "vocab").mkdir(parents=True)
    (tmp_path / "pack.yaml").write_text(f"name: {name}\nversion: 1.0.0\n", encoding="utf-8")
    (tmp_path / "vocab" / f"{scheme}.yaml").write_text(
        yaml.safe_dump({"scheme": scheme, "concepts": [
            {"code": code, "label": {"ru": code, "en": code}, "definition": {"ru": definition}}]},
            allow_unicode=True), encoding="utf-8")
    return tmp_path


def _commit_atom(pg, kind):
    return records.commit(pg, [Item("atom", {"kind": kind, "label": {"ru": "Проверка"}, "sources": []})],
                          agent=AGENT)


# --- словарь ядра и служебные перечни ---

def test_core_vocabulary_sizes():
    counts = Counter(c.scheme for c in packs.load_pack(packs.CORE_PACK).concepts)
    assert counts["kind"] == 18 and counts["entity_class"] == 0
    assert counts["rel"] == 13 and counts["selector_type"] == 14
    assert Counter(c.scheme for c in packs.service_concepts())["status"] == 7


def test_all_concepts_have_ru_and_en_labels():
    core = packs.load_pack(packs.CORE_PACK).concepts
    for c in core + packs.service_concepts():
        assert c.label.ru and c.label.en, f"{c.scheme}.{c.code}: нет подписи ru или en"
        assert c.definition and c.definition.ru, f"{c.scheme}.{c.code}: нет определения"


def test_relations_describe_ends_and_inverse():
    rel = {c.code: c for c in packs.load_pack(packs.CORE_PACK).concepts if c.scheme == "rel"}
    for code, c in rel.items():
        assert c.pairs, code
        assert c.inverse_label and c.inverse_label.ru, code
        assert isinstance(c.symmetric, bool), code
    assert all(c.pairs == ["atom>atom"] for c in rel.values())
    assert {code for code, c in rel.items() if c.via_field} == {"about", "derived_from"}
    assert {code for code, c in rel.items() if c.symmetric} == {"contradicts", "same_as", "see_also"}


def test_no_duplicates_in_core():
    codes = Counter((c.scheme, c.code) for c in packs.load_pack(packs.CORE_PACK).concepts)
    assert [k for k, n in codes.items() if n > 1] == []


def test_unknown_annotation_is_an_error(tmp_path, monkeypatch):
    schema = yaml.safe_load(packs.SCHEMA_FILE.read_text(encoding="utf-8"))
    schema["enums"]["Status"]["permissible_values"]["draft"]["annotations"]["labl_ru"] = "опечатка"
    broken = tmp_path / "amemo_v1.yaml"
    broken.write_text(yaml.safe_dump(schema, allow_unicode=True), encoding="utf-8")
    monkeypatch.setattr(packs, "SCHEMA_FILE", broken)
    with pytest.raises(packs.PackError, match="Status.draft.*labl_ru"):
        packs.service_concepts()


def test_bad_vocabulary_file_names_the_file(tmp_path):
    (tmp_path / "pack.yaml").write_text("name: bad\nversion: 1.0.0\n", encoding="utf-8")
    (tmp_path / "vocab").mkdir()
    (tmp_path / "vocab" / "broken.yaml").write_text(
        "scheme: property\nconcepts:\n  - {code: w, label: {ru: w, en: w}, unit: kPa, plausible_min: '0.1'}\n",
        encoding="utf-8")
    with pytest.raises(packs.PackError, match="broken.yaml"):
        packs.load_pack(tmp_path)


@pytest.mark.parametrize("key, value", [
    ("font", "url(https://example.org/font)"), ("size", "14px"), ("width", "full"), ("color", "red"),
])
def test_unknown_text_style_names_the_template_and_key(tmp_path, key, value):
    root = shutil.copytree(EXAMPLE, tmp_path / "example")
    file = root / "templates" / "idea.yaml"
    template = yaml.safe_load(file.read_text(encoding="utf-8"))
    template["ui"] = {"style": {key: value}}
    file.write_text(yaml.safe_dump(template, allow_unicode=True), encoding="utf-8")
    with pytest.raises(packs.PackError) as error:
        packs.load_packs([packs.CORE_PACK, root])
    assert "idea.yaml" in str(error.value) and f"ui.style.{key}" in str(error.value)
    assert json_errors("Template", template)


# --- согласованность пакетов ---

def test_core_override_is_rejected(tmp_path):
    other = _pack(tmp_path, "other", code="fact")
    with pytest.raises(packs.PackError, match="redefines a code of the core"):
        packs.load_packs([packs.CORE_PACK, other])


def test_two_packs_one_code_is_rejected(tmp_path):
    a = _pack(tmp_path / "a", "pack_a", definition="Одно определение.")
    b = _pack(tmp_path / "b", "pack_b", definition="Другое определение.")
    with pytest.raises(packs.PackError, match="pack_b.*already defined by the pack pack_a"):
        packs.load_packs([packs.CORE_PACK, a, b])


def test_pack_twice_is_rejected(tmp_path):
    a = _pack(tmp_path / "a", "pack_a")
    b = _pack(tmp_path / "b", "pack_a")
    with pytest.raises(packs.PackError, match="occurs twice"):
        packs.load_packs([packs.CORE_PACK, a, b])


# --- запись значений из пакетов ---

def test_core_kind_accepted_foreign_rejected(pg):
    db.prepare(pg)
    _commit_atom(pg, "fact")                                   # код ядра принимается
    with pytest.raises(records.RecordError, match="the loaded packs have no such code"):
        _commit_atom(pg, "no_such_kind")
    # и на уровне базы — внешний ключ, без приложения
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        pg.execute("INSERT INTO atom (id, kind, status, created_at, status_changed_at) "
                   "VALUES (%s, 'no_such_kind', 'draft', now(), now())", (uuid7(),))


def test_example_pack_adds_codes_and_template(pg, monkeypatch, tmp_path):
    example = shutil.copytree(EXAMPLE, tmp_path / "example")
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK, example])
    db.prepare(pg)
    _commit_atom(pg, "idea")
    records.commit(pg, [Item("atom", {"kind": "collection", "label": {"ru": "Подборка"}})], agent=AGENT)
    origin = pg.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = 'idea'").fetchone()[0]
    assert origin == "example"
    assert pg.execute("SELECT 1 FROM template WHERE code = 'idea' AND version = '1.0.0'").fetchone()
    # чужой код и с пакетом-примером не проходит
    with pytest.raises(records.RecordError, match="the loaded packs have no such code"):
        _commit_atom(pg, "norm")


def test_same_version_other_content_is_rejected(pg, monkeypatch, tmp_path):
    example = shutil.copytree(EXAMPLE, tmp_path / "example")
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK, example])
    db.prepare(pg)
    (example / "pack.yaml").write_text((example / "pack.yaml").read_text(encoding="utf-8") + "# другая правка\n",
                                       encoding="utf-8")
    with pytest.raises(db.MigrationError, match="pack example 1.0.0.*raise the version"):
        db.load_vocab(pg)


def test_pack_table_stores_version_and_digest(pg):
    db.prepare(pg)
    rows = pg.execute("SELECT name, version, digest FROM pack").fetchall()
    assert [(r[0], r[1]) for r in rows] == [("core", "2.2.2"), ("team", "1.0.0")]
    assert all(len(r[2]) == 64 for r in rows)
    db.prepare(pg)                                             # повторно — без ошибок и дублей
    assert pg.execute("SELECT count(*) FROM pack").fetchone()[0] == 2


def test_disappeared_used_code_is_rejected(pg, monkeypatch, tmp_path):
    example = shutil.copytree(EXAMPLE, tmp_path / "example")
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK, example])
    db.prepare(pg)
    _commit_atom(pg, "idea")
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK])
    with pytest.raises(db.MigrationError, match="example.*has disappeared"):
        db.load_vocab(pg)
    # ошибка откатила всю загрузку: понятие на месте
    assert pg.execute("SELECT 1 FROM concept WHERE scheme = 'kind' AND code = 'idea'").fetchone()


def test_disappeared_unused_code_is_removed(pg, monkeypatch, tmp_path):
    example = shutil.copytree(EXAMPLE, tmp_path / "example")
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK, example])
    db.prepare(pg)
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK])
    db.load_vocab(pg)
    assert pg.execute("SELECT count(*) FROM concept WHERE origin = 'example'").fetchone()[0] == 0


# --- дайджест пакета: одинаков при CRLF и на любой ОС ---

def _old_digest(path: Path) -> str:
    """Дайджест в прежнем виде (до учёта CRLF): для файлов с LF новый обязан совпадать с ним."""
    import hashlib

    digest = hashlib.sha256()
    for file in sorted(p for p in path.rglob("*") if p.is_file() and p.suffix in (".yaml", ".md")):
        digest.update(file.relative_to(path).as_posix().encode("utf-8"))
        digest.update(b"\0")
        digest.update(file.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def test_pack_digest_is_the_same_with_crlf_line_endings(tmp_path):
    """git в Windows с core.autocrlf=true выдаёт файлы пакета с CRLF: дайджест не должен расходиться с базой."""
    copy = tmp_path / "core"
    shutil.copytree(packs.CORE_PACK, copy)
    lf = packs.load_pack(copy).digest
    for file in copy.rglob("*"):
        if file.is_file() and file.suffix in (".yaml", ".md"):
            file.write_bytes(file.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
    assert packs.load_pack(copy).digest == lf


def test_legacy_digest_keeps_the_value_stored_in_existing_bases(tmp_path):
    """Дайджест прежнего вида (с .md) — тот, что записан в базах до 0.1.0a17: по нему старые строки pack узнаются."""
    copy = tmp_path / "core"
    shutil.copytree(packs.CORE_PACK, copy)
    assert packs.legacy_digest(copy) == _old_digest(copy) == packs.load_pack(packs.CORE_PACK).legacy_digest


def test_pack_digest_covers_only_what_goes_into_the_base(tmp_path):
    """pack.yaml, vocab/*.yaml, templates/*.yaml — да; skills/, README.md и прочие файлы — нет."""
    copy = tmp_path / "core"
    shutil.copytree(packs.CORE_PACK, copy)
    before = packs.pack_digest(copy)
    for skill in (copy / "skills").rglob("*.md"):
        skill.write_text(skill.read_text(encoding="utf-8") + "\nещё строка\n", encoding="utf-8")
    (copy / "README.md").write_text("про пакет\n", encoding="utf-8")
    (copy / "notes.yaml").write_text("x: 1\n", encoding="utf-8")
    assert packs.pack_digest(copy) == before
    for part in ("pack.yaml", "vocab/kind.yaml", "templates/note.yaml"):
        changed = tmp_path / part.replace("/", "-")
        shutil.copytree(packs.CORE_PACK, changed)
        (changed / part).write_text((changed / part).read_text(encoding="utf-8") + "# правка\n", encoding="utf-8")
        assert packs.pack_digest(changed) != before, part


def test_pack_digest_orders_files_by_path_parts_not_by_platform_rules(tmp_path):
    """WindowsPath сортирует без учёта регистра: README.md и pack.yaml (vocab/Kind.yaml и pack.yaml) шли бы в другом
    порядке, чем в Linux."""
    one, two = tmp_path / "one", tmp_path / "two"
    for folder in (one, two):
        folder.mkdir()
    for folder in (one, two):
        (folder / "vocab").mkdir()
    (one / "vocab" / "Kind.yaml").write_text("про пакет\n", encoding="utf-8")
    (one / "pack.yaml").write_text("name: x\n", encoding="utf-8")
    (two / "pack.yaml").write_text("name: x\n", encoding="utf-8")
    (two / "vocab" / "Kind.yaml").write_text("про пакет\n", encoding="utf-8")
    (one / "README.md").write_text("про пакет\n", encoding="utf-8")
    (two / "README.md").write_text("про пакет\n", encoding="utf-8")
    assert packs.pack_digest(one) == packs.pack_digest(two)
    assert packs.legacy_digest(one) == packs.legacy_digest(two)
    import hashlib

    text = b"\xd0\xbf\xd1\x80\xd0\xbe \xd0\xbf\xd0\xb0\xd0\xba\xd0\xb5\xd1\x82\n"
    assert packs.pack_digest(one) == hashlib.sha256(b"pack.yaml\0name: x\n\0vocab/Kind.yaml\0" + text + b"\0").hexdigest()
    assert packs.legacy_digest(one) == hashlib.sha256(
        b"README.md\0" + text + b"\0pack.yaml\0name: x\n\0vocab/Kind.yaml\0" + text + b"\0").hexdigest()


def test_core_has_object_kinds_and_no_entity_classes():
    core = packs.load_pack(packs.CORE_PACK)
    kinds = {c.code: c for c in core.concepts if c.scheme == "kind"}
    preset = {"project", "document", "edition", "organization", "person", "place", "software", "topic", "artifact"}
    assert preset <= set(kinds)
    assert {getattr(kinds[k].family, "value", kinds[k].family) for k in preset} == {"object"}
    assert not [c for c in core.concepts if c.scheme == "entity_class"]
    assert {t.code for t in core.templates if t.extends and "object" in t.extends} == preset
    assert next(t for t in core.templates if t.code == "object").abstract is True


def test_old_pack_with_entity_classes_loads_as_kinds():
    pack = packs.load_pack(Path(__file__).resolve().parents[1] / "tools" / "sample-pack" / "meteo")
    sensor = next(c for c in pack.concepts if c.code == "sensor")
    assert sensor.scheme == "kind" and getattr(sensor.family, "value", sensor.family) == "object"
    assert all(pair == "atom>atom" for c in pack.concepts if c.scheme == "rel" for pair in c.pairs or [])
    stored = next(t for t in pack.templates if t.code == "sensor")
    assert getattr(stored.target, "value", stored.target) == "entity"           # stored as in the file
    packs.load_packs([packs.CORE_PACK, pack.path])                 # target entity templates check as atom templates
