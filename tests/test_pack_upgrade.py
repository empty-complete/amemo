"""Обновление базы, в которую пакеты загрузил прежний выпуск: дайджест пакета без текстов skills/.

До 0.1.0a17 дайджест пакета считался и по skills/*.md: правка текста навыка без новой версии ядра (0.1.0a15, 0.1.0a16)
давала «pack core 2.0.0: already loaded with other content», и обновление с 0.1.0a14 откатывалось. Ядро из
tests/fixtures/core-v0.1.0a14 — пакет ровно таким, каким его поставил выпуск 0.1.0a14 (git archive v0.1.0a14)."""
import importlib.util
import json
import re
import shutil
import subprocess
import tarfile
from io import BytesIO
from pathlib import Path

import pytest
import yaml

from amemo import bundle, db, packs

TOOL = Path(__file__).resolve().parents[1] / "tools" / "check_pack_versions.py"
CORE_A14 = Path(__file__).with_name("fixtures") / "core-v0.1.0a14"
EXAMPLE = Path(__file__).with_name("packs") / "example"
A14, A15 = ("99e76cb96c50c0fcb6ee7c292cc8b0bb82dfcc715ec052dea99bb5eb07fdb72d",
            "0266d89f66b8ed356d3e524d38248563f8be61d7873c72656d6fedbb493a756e")
# дайджест нового вида ядра 2.0.0 (выпуски 0.1.0a14–0.1.0a18): ключ packs.SHIPPED_LEGACY
CORE_200 = "cc102e3a72810e4d986978d2d5ccdfc136bc3430a96cb4ac601346566063c7b9"


def _state(conn):
    pack = conn.execute("SELECT name, version, digest FROM pack ORDER BY name, version").fetchall()
    concepts = {tuple(r) for r in conn.execute("SELECT scheme, code FROM concept WHERE origin = 'core'")}
    active = conn.execute("SELECT code, version FROM template_active ORDER BY code").fetchall()
    return pack, concepts, active


def test_fixture_is_the_core_of_0_1_0a14():
    """Фикстура — ядро выпуска 0.1.0a14: его дайджест прежнего вида и есть тот, что записан в базах пользователей."""
    old = packs.load_pack(CORE_A14)
    assert (old.name, old.version, old.legacy_digest) == ("core", "2.0.0", A14)
    # в базу 0.1.0a14 писал то же, что ядро 2.0.0 последующих выпусков: различались только тексты skills/
    assert old.digest == CORE_200


def test_base_prepared_by_0_1_0a14_prepares_with_current_code(pg, monkeypatch):
    """База, в которую ядро поставил 0.1.0a14, готовится нынешним кодом без ошибки, и её словарь — как у новой.

    Выпуск 0.1.0a14 записал строку ядра с дайджестом прежнего вида своих файлов (A14, test_fixture_is_the_core_of_0_1_0a14):
    он и записывается в строку после загрузки фикстуры. Нынешнее ядро — новая версия: её строка добавляется рядом, строка
    2.0.0 остаётся историей, понятия ядра 2.0.0 остаются, новые — добавляются."""
    with monkeypatch.context() as m:
        m.setattr(packs, "discover", lambda: [CORE_A14])
        db.prepare(pg)
    pg.execute("UPDATE pack SET digest = %s WHERE name = 'core'", (A14,))
    _, concepts_before, active_before = _state(pg)

    db.prepare(pg)

    core = packs.load_pack(packs.CORE_PACK)
    pack, concepts, active = _state(pg)
    assert [p[0] for p in pack] == ["core", "core", "team"]                  # ядро 2.0.0 — историей, нынешнее — рядом
    assert pack[:2] == [("core", "2.0.0", A14), ("core", core.version, core.digest)]
    assert concepts_before < concepts == {(c.scheme, c.code) for c in core.concepts}
    shipped_team = {t.code for t in packs.load_pack(packs.TEAM_PACK).templates}       # пакет team — рядом с ядром
    assert [a for a in active if a[0] not in shipped_team] == sorted((t.code, t.version) for t in core.templates)
    assert {code for code, _ in active if code not in shipped_team} == {code for code, _ in active_before}
    assert pg.execute("SELECT count(*) FROM template_active").fetchone()[0] == \
        pg.execute("SELECT count(DISTINCT code) FROM template_active").fetchone()[0]
    db.prepare(pg)                                                       # повторно — без ошибок и перемен
    assert _state(pg) == (pack, concepts, active)


@pytest.mark.parametrize("version", ["2.2.0", "2.2.2"])
def test_core_with_earlier_words_upgrades(pg, monkeypatch, tmp_path, version):
    """The three templates were 1.0.0 in both a19 and the early a20 builds."""
    archive = subprocess.check_output(["git", "archive", "v0.1.0a19", "amemo/packs/core"], cwd=TOOL.parents[1])
    with tarfile.open(fileobj=BytesIO(archive)) as tar:
        tar.extractall(tmp_path, filter="data")
    old = tmp_path / "amemo/packs/core"
    assert packs.SAME_CODES["core", "2.2.3"] == ("2.2.0", packs.pack_digest(old))
    if version == "2.2.2":
        # All changes to the pack since a19, up to 2.2.2. Skills do not enter the digest.
        for path in ("templates/has_label.yaml", "templates/decision.yaml", "vocab/rel.yaml"):
            shutil.copyfile(packs.CORE_PACK / path, old / path)
        manifest = old / "pack.yaml"
        manifest.write_bytes(manifest.read_bytes().replace(b"version: 2.2.0", b"version: 2.2.2"))
    with monkeypatch.context() as m:
        m.setattr(packs, "discover", lambda: [old, packs.TEAM_PACK])
        db.prepare(pg)
    before, concepts, active = _state(pg)
    assert ("core", version, packs.pack_digest(old)) in before
    db.prepare(pg)
    after, current, upgraded = _state(pg)
    assert set(after) - set(before) == {("core", "2.2.3", packs.pack_digest(packs.CORE_PACK))}
    assert current == concepts
    for code in ("object", "topic", "artifact"):
        assert (code, "1.0.0") in active and (code, "1.0.1") in upgraded


@pytest.mark.parametrize("stored", [A14, A15])
def test_core_row_of_any_released_version_is_accepted(pg, stored, monkeypatch):
    """Строка ядра 2.0.0 с дайджестом, с которым его ставили 0.1.0a14 и 0.1.0a15, принимается и переписывается, пока
    загружается то же ядро 2.0.0."""
    monkeypatch.setattr(packs, "discover", lambda: [CORE_A14])
    db.prepare(pg)
    pg.execute("UPDATE pack SET digest = %s WHERE name = 'core'", (stored,))
    db.load_vocab(pg)
    assert pg.execute("SELECT digest FROM pack WHERE name = 'core'").fetchone()[0] == CORE_200


def _example_with_skill(tmp_path):
    example = shutil.copytree(EXAMPLE, tmp_path / "example")
    (example / "skills" / "example-skill").mkdir(parents=True)
    (example / "skills" / "example-skill" / "SKILL.md").write_text("Текст для агента.\n", encoding="utf-8")
    return example


def test_old_style_row_of_own_pack_is_accepted_and_rewritten(pg, monkeypatch, tmp_path):
    """Пакет из AMEMO_PACKS с .md и той же версией: строка с дайджестом прежнего вида принимается и переписывается."""
    example = _example_with_skill(tmp_path)
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK, example])
    db.prepare(pg)
    pg.execute("UPDATE pack SET digest = %s WHERE name = 'example'", (packs.legacy_digest(example),))
    db.load_vocab(pg)
    assert pg.execute("SELECT digest FROM pack WHERE name = 'example'").fetchone()[0] == packs.pack_digest(example)
    assert packs.pack_digest(example) != packs.legacy_digest(example)


def test_skill_only_change_is_accepted(pg, monkeypatch, tmp_path):
    example = _example_with_skill(tmp_path)
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK, example])
    db.prepare(pg)
    before = packs.pack_digest(example)
    (example / "skills" / "example-skill" / "SKILL.md").write_text("Другой текст для агента.\n", encoding="utf-8")
    (example / "README.md").write_text("Про пакет.\n", encoding="utf-8")
    db.load_vocab(pg)
    assert packs.pack_digest(example) == before
    assert pg.execute("SELECT digest FROM pack WHERE name = 'example'").fetchone()[0] == before


def test_vocabulary_change_under_the_same_version_is_refused(pg, monkeypatch, tmp_path):
    example = _example_with_skill(tmp_path)
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK, example])
    db.prepare(pg)
    vocab = next((example / "vocab").glob("*.yaml"))
    data = yaml.safe_load(vocab.read_text(encoding="utf-8"))
    data["concepts"][0]["definition"] = {"ru": "Другое определение."}
    vocab.write_text(yaml.safe_dump(data, allow_unicode=True), encoding="utf-8")
    with pytest.raises(db.MigrationError, match="pack example 1.0.0.*raise the version"):
        db.load_vocab(pg)


def test_template_change_under_the_same_version_is_refused(pg, monkeypatch, tmp_path):
    example = _example_with_skill(tmp_path)
    monkeypatch.setattr(packs, "discover", lambda: [packs.CORE_PACK, example])
    db.prepare(pg)
    template = next((example / "templates").glob("*.yaml"))
    template.write_text(template.read_text(encoding="utf-8") + "# правка шаблона\n", encoding="utf-8")
    with pytest.raises(db.MigrationError, match="pack example 1.0.0.*raise the version"):
        db.load_vocab(pg)


def test_old_style_row_of_another_content_is_refused(pg, monkeypatch):
    """Дайджест прежнего вида, который не сходится ни с нынешними файлами, ни с выпусками, — по-прежнему отказ."""
    db.prepare(pg)
    pg.execute("UPDATE pack SET digest = %s WHERE name = 'core'", ("0" * 64,))
    with pytest.raises(db.MigrationError, match=f"pack core {packs.load_pack(packs.CORE_PACK).version}.*raise the version"):
        db.load_vocab(pg)


def test_shipped_legacy_digest_does_not_cover_another_core_content(tmp_path, monkeypatch):
    """Разрешение SHIPPED_LEGACY привязано к содержимому ядра: правка словаря ядра без новой версии его снимает."""
    core = shutil.copytree(CORE_A14, tmp_path / "core")
    vocab = core / "vocab" / "kind.yaml"
    vocab.write_text(vocab.read_text(encoding="utf-8") + "# правка словаря\n", encoding="utf-8")
    assert not packs.same_content(packs.load_pack(core), A14)
    assert packs.same_content(packs.load_pack(CORE_A14), A14)
    assert not packs.same_content(packs.load_pack(packs.CORE_PACK), A14)       # ядро другой версии


def test_bundle_of_an_earlier_release_passes_the_pack_check(pg, monkeypatch, tmp_path):
    """Подборка 0.1.0a14–0.1.0a16 несёт дайджест ядра прежнего вида: проверка пакетов её принимает — и в базе, где
    загружено то же ядро 2.0.0, и в базе с более новым ядром (новое ядро содержит всё прежнего)."""
    monkeypatch.setattr(packs, "discover", lambda: [CORE_A14])
    db.prepare(pg)
    root = tmp_path / "b"
    root.mkdir()
    manifest = {"packs": [{"name": "core", "version": "2.0.0", "digest": A15, "requires": {}}]}
    assert bundle._check_packs(pg, manifest, root, root) == []
    manifest["packs"][0]["digest"] = "0" * 64
    with pytest.raises(bundle.BundleError, match="core 2.0.0 \\(loaded with another digest\\)"):
        bundle._check_packs(pg, json.loads(json.dumps(manifest)), root, root)
    monkeypatch.undo()
    db.prepare(pg)                                              # нынешнее ядро — более новая версия
    manifest["packs"][0]["digest"] = A15
    assert bundle._check_packs(pg, manifest, root, root) == []


def test_a_bundle_of_the_last_release_is_taken_by_a_pack_of_new_words(pg, tmp_path):
    """The pack team 1.0.1 changed a phrase alone: a bundle names 1.0.0, also in a base that never held it."""
    db.prepare(pg)
    assert pg.execute("SELECT version FROM pack WHERE name = 'team'").fetchall() == [("1.0.1",)]
    version, digest = packs.SAME_CODES["team", "1.0.1"]
    row = {"name": "team", "version": version, "digest": digest}
    assert packs.as_released({**row, "version": "1.0.1", "digest": packs.load_pack(packs.TEAM_PACK).digest}) == row
    assert bundle._check_packs(pg, {"packs": [row]}, tmp_path, tmp_path) == []
    with pytest.raises(bundle.BundleError, match="team 1.0.0"):
        bundle._check_packs(pg, {"packs": [{**row, "digest": "0" * 64}]}, tmp_path, tmp_path)


def test_the_named_release_is_compared_with_its_tag(tmp_path, monkeypatch):
    """tools/check_pack_versions.py: ядро с новыми словами называет выпуск (packs.SAME_CODES) — версия и дайджест из
    метки; следующее такое ядро называет тот же выпуск, а не промежуточное."""
    spec = importlib.util.spec_from_file_location("check_pack_versions", TOOL)
    tool = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tool)

    def core(patch: int) -> Path:
        shutil.copytree(packs.CORE_PACK, tmp_path / str(patch) / "core")
        manifest = tmp_path / str(patch) / "core" / "pack.yaml"
        manifest.write_text(re.sub(r"(?m)^version: .*$", f"version: 9.0.{patch}", manifest.read_text(encoding="utf-8")),
                            encoding="utf-8")
        return tmp_path / str(patch)

    released, now, later = core(0), core(1), core(2)
    row = ("9.0.0", packs.load_pack(released / "core").digest)
    monkeypatch.setattr(packs, "SAME_CODES", {("core", "9.0.1"): row, ("core", "9.0.2"): row})
    assert tool.problems(now, released, "v9") == [] == tool.problems(later, now, "v10")
    monkeypatch.setattr(packs, "SAME_CODES", {("core", "9.0.1"): ("9.0.0", "0" * 64)})
    [line] = tool.problems(now, released, "v9")
    assert "packs.SAME_CODES" in line and row[1] in line
