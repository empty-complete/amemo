"""Источник Evernote (amemo/migrate/evernote.py) без базы: образец tests/fixtures/evernote — два блокнота .enex;
ресурс по MD5, ресурс без ссылки, ресурс, которого нет, зашифрованный текст, флажки, таблица, ссылка, которая
находится по названию, и две, которые не находятся (нет такой заметки; название у двух заметок), напоминание, две
заметки с одним временем создания и названием. Недоверенный XML: объявления сущностей и внешние сущности
отвергаются, ресурс сверх предела не читается."""
import hashlib
import shutil
from pathlib import Path

import pytest

from amemo import bundle
from amemo.migrate import MigrationError, evernote

FIXTURE = Path(__file__).parent / "fixtures" / "evernote"
WORK = "Рабочий блокнот"
SNOW = f"{WORK}/20240115T093000Z Снеговая нагрузка"


@pytest.fixture
def books(tmp_path) -> Path:
    return Path(shutil.copytree(FIXTURE, tmp_path / "Выгрузка"))


def notes(source) -> dict:
    return {n.path: n for n in source.notes}


def test_the_sample_export_is_read_whole(books, tmp_path):
    source = evernote.read([books], tmp_path / "work")
    assert source.kind == "evernote" and source.name == "Evernote"
    assert sorted(notes(source)) == [
        "Личное/- Ветровая нагрузка", "Личное/20231201T190000Z Список покупок", SNOW,
        f"{WORK}/20240116T080000Z Ветровая нагрузка", f"{WORK}/20240117T100000Z Без названия",
        f"{WORK}/20240117T100000Z Без названия (2)"]
    assert source.unsupported == {"encrypted": 1, "reminder": 1, "missing_media": 1}
    assert source.dangling == [
        (SNOW, "[Ветровая нагрузка](evernote:///view/123/s1/bbbb-2222/bbbb-2222/)"),
        (SNOW, "[Старая заметка](evernote:///view/123/s1/cccc-3333/cccc-3333/)")]
    assert [a.path for a in source.attachments] == [f"{SNOW}/схема.png", f"{SNOW}/отчёт.pdf", f"{SNOW}/черновик.txt"]
    assert source.unused == [f"{SNOW}/черновик.txt"]
    assert len(source.warnings) == 1 and "same created time and title" in source.warnings[0]


def test_one_notebook_names_the_crystal_and_is_the_top_folder(books, tmp_path):
    source = evernote.read([books / "Личное.enex"], tmp_path / "work")
    assert source.name == "Личное"
    assert {n.folder for n in source.notes} == {"Личное"}


def test_titles_tags_dates_and_provenance(books, tmp_path):
    found = notes(evernote.read([books], tmp_path / "work"))
    snow = found[SNOW]
    assert (snow.title, snow.tags, snow.folder) == ("Снеговая нагрузка", ["снег", "расчёт"], WORK)
    assert (snow.created, snow.updated) == ("2024-01-15T09:30:00Z", "2024-03-01T12:00:00Z")
    assert snow.origin == {"import_url": "https://example.org/sp20", "import_author": "Анна Петрова"}
    assert snow.hash.startswith("sha256:")
    undated = found["Личное/- Ветровая нагрузка"]
    assert (undated.created, undated.updated, undated.origin) == (None, None, {})


def test_enml_becomes_markdown_with_attachments_by_md5(books, tmp_path):
    source = evernote.read([books], tmp_path / "work")
    body = notes(source)[SNOW].body
    assert body.startswith("# Снеговая нагрузка\n\nРасчёт по **СП 20.13330** для *кровли* корпуса А.")
    assert "- [x] Собрать нагрузки\n- [ ] Проверить мешки" in body
    assert "- район III\n- уклон 5°\n    - без снегозадержания" in body
    assert "| **Участок** | Нагрузка, кПа |\n| --- | --- |\n| А | 1,5 |\n| Б | 2,1 |" in body
    assert "![схема.png](<схема.png>)" in body and "[отчёт.pdf](<отчёт.pdf>)" in body
    assert "```\nq = mu * s0\nq = 1.5\n```" in body
    png = next(a for a in source.attachments if a.path.endswith("схема.png"))
    assert png.file.name == hashlib.md5(png.file.read_bytes()).hexdigest()
    assert png.file.read_bytes() == (Path(__file__).parent / "fixtures/obsidian-vault/Вложения/схема.png").read_bytes()
    shopping = notes(source)["Личное/20231201T190000Z Список покупок"].body
    assert "- [x] молоко" in shopping and "- [ ] хлеб" in shopping and evernote.MISSING_MEDIA in shopping
    assert "[зашифрованный фрагмент не перенесён]" in notes(source)[f"{WORK}/20240116T080000Z Ветровая нагрузка"].body


def test_links_resolve_only_by_a_unique_title(books, tmp_path):
    snow = notes(evernote.read([books], tmp_path / "work"))[SNOW]
    assert [(lk.target, lk.label) for lk in snow.links] == [
        ("Личное/20231201T190000Z Список покупок", None), (None, "Ветровая нагрузка"), (None, "Старая заметка")]
    assert "См. [[Список покупок]], [Ветровая нагрузка](evernote:///" in snow.body


def test_reading_again_gives_the_same_paths_and_hashes(books, tmp_path):
    first = {n.path: n.hash for n in evernote.read([books], tmp_path / "work").notes}
    assert {n.path: n.hash for n in evernote.read([books], tmp_path / "work").notes} == first
    text = (books / f"{WORK}.enex").read_text(encoding="utf-8").replace("Остальное — в отчёте.", "Остальное — позже.")
    (books / f"{WORK}.enex").write_text(text, encoding="utf-8")
    changed = {n.path: n.hash for n in evernote.read([books], tmp_path / "work").notes}
    assert [p for p in first if first[p] != changed[p]] == [f"{WORK}/20240116T080000Z Ветровая нагрузка"]


ENTITIES = """<?xml version="1.0"?>
<!DOCTYPE en-export [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>
<en-export><note><title>&b;</title><content><![CDATA[<en-note/>]]></content></note></en-export>"""
EXTERNAL = """<?xml version="1.0"?>
<!DOCTYPE en-export [<!ENTITY secret SYSTEM "file:///etc/passwd">]>
<en-export><note><title>&secret;</title><content><![CDATA[<en-note/>]]></content></note></en-export>"""
PARAMETER = """<?xml version="1.0"?>
<!DOCTYPE en-export [<!ENTITY % remote SYSTEM "http://127.0.0.1:9/x.dtd"> %remote;]>
<en-export><note><title>x</title><content><![CDATA[<en-note/>]]></content></note></en-export>"""


@pytest.mark.parametrize("text", [ENTITIES, EXTERNAL, PARAMETER], ids=["expansion", "external", "parameter"])
def test_entity_declarations_are_refused(tmp_path, text):
    (tmp_path / "Злой.enex").write_text(text, encoding="utf-8")
    with pytest.raises(MigrationError, match="entity declaration"):
        evernote.read([tmp_path / "Злой.enex"], tmp_path / "work")


def test_not_an_export_and_broken_xml(tmp_path):
    (tmp_path / "a.enex").write_text("<html><body/></html>", encoding="utf-8")
    with pytest.raises(MigrationError, match="not an Evernote export"):
        evernote.read([tmp_path / "a.enex"], tmp_path / "work")
    (tmp_path / "b.enex").write_text("<en-export><note><title>x</note>", encoding="utf-8")
    with pytest.raises(MigrationError, match="not a readable Evernote export"):
        evernote.read([tmp_path / "b.enex"], tmp_path / "work")
    (tmp_path / "пусто").mkdir()
    with pytest.raises(MigrationError, match="no Evernote notebooks"):
        evernote.read([tmp_path / "пусто"], tmp_path / "work")


def test_resources_over_the_limit_or_broken_are_not_read(books, tmp_path, monkeypatch):
    monkeypatch.setattr(evernote, "MAX_RESOURCE", 50)          # схема 44 байта, отчёт 75, черновик 93
    source = evernote.read([books / f"{WORK}.enex"], tmp_path / "work")
    assert [a.path for a in source.attachments] == [f"{SNOW}/схема.png"]
    assert sum("over the limit of 50 bytes" in w for w in source.warnings) == 2
    assert source.unsupported["missing_media"] == 1                 # отчёт.pdf упомянут, но не прочитан
    assert not [f for f in (tmp_path / "work").iterdir() if f.name.startswith(".part-")]
    monkeypatch.setattr(bundle, "MAX_UNPACKED", 100)
    with pytest.raises(MigrationError) as e:
        evernote.read([books / f"{WORK}.enex"], tmp_path / "work3")
    assert e.value.code == "too_large"
