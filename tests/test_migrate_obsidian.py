"""Источник Obsidian (amemo/migrate/obsidian.py) без базы: образец хранилища tests/fixtures/obsidian-vault — вложенные
папки, кириллица, связи трёх видов, ссылка в никуда, вложения с ссылкой и без, теги в шапке и в тексте, псевдонимы,
.canvas; ссылки и теги не читаются в коде, адресах и заголовках; чтение папки не выходит по символическим ссылкам и
держит пределы распаковки архива."""
import os
import shutil
from pathlib import Path

import pytest

from amemo import bundle
from amemo.migrate import MigrationError, folder_root, obsidian, unpacked_root

VAULT = Path(__file__).parent / "fixtures" / "obsidian-vault"


@pytest.fixture
def vault(tmp_path) -> Path:
    return Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))


def notes(source) -> dict:
    return {n.path: n for n in source.notes}


def test_the_sample_vault_is_read_whole(vault):
    source = obsidian.read(vault)
    found = notes(source)
    assert source.kind == "obsidian" and source.name == "Хранилище"
    assert sorted(found) == ["Входящие/Идея.md", "Входящие/Снег.md", "Глубоко/1/2/3/4/5/6/7/8/Дно.md", "Ошибка.md",
                             "Проекты/Кампус/Нагрузка ветра.md", "Проекты/Кампус/Расчёты/Сводка.md",
                             "Проекты/Кампус/Снег.md", "Справочник.md"]            # .trash и .obsidian — нет
    assert [(a.path, a.size) for a in source.attachments] == [
        (p, (vault / p).stat().st_size) for p in ("Вложения/лишний.txt", "Вложения/отчёт.pdf", "Вложения/схема.png")]
    assert source.unused == ["Вложения/лишний.txt"]
    assert source.dangling == [("Входящие/Идея.md", "[[Несуществующая заметка]]"),
                               ("Проекты/Кампус/Расчёты/Сводка.md", "[в никуда](../Нет%20такой.md)")]
    assert source.unsupported == {"settings": 1, "canvas": 1, "block_ref": 1, "dataview": 1, "templater": 1}
    assert source.warnings == []


def test_titles_tags_aliases_and_dates(vault):
    found = notes(obsidian.read(vault))
    ref = found["Справочник.md"]
    assert (ref.title, ref.tags, ref.aliases) == ("Справочник", ["справка", "термины"], ["Глоссарий", "Словарь терминов"])
    assert (ref.created, ref.updated) == ("2024-03-01", "2024-05-02")
    assert ref.hash.startswith("sha256:") and ref.folder is None
    assert found["Проекты/Кампус/Снег.md"].title == "Снеговая нагрузка"                    # title из шапки
    assert found["Входящие/Идея.md"].title == "Идея"                                       # имя файла
    assert found["Входящие/Идея.md"].tags == ["идея", "входящие"]        # не из кода, адреса и комментария
    assert found["Проекты/Кампус/Нагрузка ветра.md"].tags == ["расчёт", "проект/кампус"]
    assert found["Проекты/Кампус/Расчёты/Сводка.md"].tags == []                   # #расчёт — в запросе dataview
    assert found["Ошибка.md"].kind == "nosuchkind"
    assert found["Глубоко/1/2/3/4/5/6/7/8/Дно.md"].folder == "Глубоко/1/2/3/4/5/6/7/8"


def test_three_link_forms_the_closest_target_and_attachments(vault):
    found = notes(obsidian.read(vault))
    idea = found["Входящие/Идея.md"]
    assert [(lk.target, lk.label) for lk in idea.links] == [
        ("Проекты/Кампус/Нагрузка ветра.md", None),           # [[Заметка]]
        ("Справочник.md", "словарь"),                          # [[псевдоним|подпись]]
        (None, None)]                                          # в никуда; [[Справочник]] в коде — не ссылка
    wind = found["Проекты/Кампус/Нагрузка ветра.md"]
    # [[Снег#Нормативы]] — ближайший Снег, в той же папке, а не во «Входящих»; путь — [[Проекты/…/Сводка]]
    assert [lk.target for lk in wind.links] == ["Проекты/Кампус/Снег.md", "Проекты/Кампус/Расчёты/Сводка.md"]
    assert wind.links[0].text == "[[Снег#Нормативы]]" and wind.body[wind.links[0].at:].startswith("[[Снег#")
    assert wind.attachments == ["Вложения/схема.png", "Вложения/отчёт.pdf"]      # ![[файл]] и ![](../../файл)
    assert [lk.target for lk in found["Проекты/Кампус/Снег.md"].links] == ["Проекты/Кампус/Нагрузка ветра.md"] * 2



def test_markdown_links_to_notes_are_links(vault):
    """Ссылки Markdown (настройка Obsidian вместо [[ ]]): от корня и от заметки, с .md и без, с разделом,
    %-кодировка с пробелом и кириллицей; адреса со схемой и якорь — не заметки, код не читается, файл — вложение."""
    summary = notes(obsidian.read(vault))["Проекты/Кампус/Расчёты/Сводка.md"]
    assert [(lk.target, lk.label) for lk in summary.links] == [
        ("Справочник.md", None),                                   # [[Справочник]]
        ("Глубоко/1/2/3/4/5/6/7/8/Дно.md", "дно"),                 # от корня, без .md, %D0%94%D0%BD%D0%BE
        ("Проекты/Кампус/Снег.md", "снег"),                        # ../Снег.md#раздел в %-кодировке
        ("Проекты/Кампус/Нагрузка ветра.md", "ветер"),             # %20
        (None, "в никуда")]                                        # https:, mailto:, #Итог, код — не ссылки
    assert summary.links[1].text == "[дно](Глубоко/1/2/3/4/5/6/7/8/%D0%94%D0%BD%D0%BE)"
    assert summary.attachments == ["Вложения/схема.png"]           # [схема](../../../Вложения/схема.png)
    assert summary.tags == []                                      # #Итог в ссылке — не тег

@pytest.mark.parametrize("text, tags", [
    ("# Заголовок\n\n## Раздел", []),
    ("#тег и #второй_тег, #проект/кампус.", ["тег", "второй_тег", "проект/кампус"]),
    ("адрес https://example.org/#якорь и a#b", []),
    ("`#код` и\n```\n#блок\n```\n~~~\n#тильды\n~~~", []),
    ("[[#Раздел]] и [ссылка](#якорь) и #2024 и #2024-й", ["2024-й"]),
    ("```inline``` код в начале строки\n#после", ["после"]),          # не открывает блок кода
    ("```\n#блок\n````\n#после", ["после"]),                          # закрывающая строка длиннее
])
def test_inline_tags(text, tags):
    assert obsidian.inline_tags(text) == tags


def test_tags_keep_their_case_and_twins_join(tmp_path):
    """Теги шапки и текста — как написаны (без перевода в строчные); тег, который отличается только регистром,
    второй раз не добавляется."""
    root = tmp_path / "Хранилище"
    root.mkdir()
    (root / "Заметка.md").write_text("---\ntags: [Работа]\n---\nТекст #работа и #Наука, #наука.", encoding="utf-8")
    assert notes(obsidian.read(root))["Заметка.md"].tags == ["Работа", "Наука"]


def test_symbolic_links_are_not_followed(vault, tmp_path):
    outside = tmp_path / "чужое"
    outside.mkdir()
    (outside / "Секрет.md").write_text("Чужая заметка вне хранилища.", encoding="utf-8")
    try:
        os.symlink(outside, vault / "Ссылка на папку", target_is_directory=True)
        os.symlink(outside / "Секрет.md", vault / "Секрет.md")
    except (OSError, NotImplementedError):
        pytest.skip("symbolic links are not available here")
    source = obsidian.read(vault)
    assert "Секрет.md" not in notes(source) and not [n for n in notes(source) if n.startswith("Ссылка")]
    assert set(source.warnings) == {"Ссылка на папку: a symbolic link — skipped",
                                    "Секрет.md: a symbolic link — skipped"}


def test_limits_of_the_archive_apply_to_a_folder(vault, monkeypatch):
    monkeypatch.setattr(bundle, "MAX_MEMBERS", 5)
    with pytest.raises(MigrationError) as e:
        obsidian.read(vault)
    assert e.value.code == "too_large"
    monkeypatch.setattr(bundle, "MAX_MEMBERS", 200_000)
    monkeypatch.setattr(bundle, "MAX_UNPACKED", 100)
    with pytest.raises(MigrationError) as e:
        obsidian.read(vault)
    assert e.value.code == "too_large"


def test_folder_root_and_unpacked_root(vault, tmp_path):
    assert folder_root(str(vault)) == vault.resolve()
    for bad, code in (("Хранилище", "invalid"), (str(tmp_path / "нет"), "not_found"),
                      (str(vault / "Справочник.md"), "invalid"), ("", "invalid")):
        with pytest.raises(MigrationError) as e:
            folder_root(bad)
        assert e.value.code == code
    only = tmp_path / "архив"
    shutil.copytree(VAULT, only / "Моё хранилище")
    assert unpacked_root(only) == (only / "Моё хранилище", "Моё хранилище")    # одна папка наверху
    assert unpacked_root(tmp_path) == (tmp_path, None)                     # наверху две папки
    empty = tmp_path / "пусто"
    empty.mkdir()
    (empty / "файл.txt").write_text("не заметка", encoding="utf-8")
    with pytest.raises(MigrationError):
        obsidian.read(empty)


def test_colours_in_prose_are_not_tags(tmp_path):
    """Цвет #fff или #1a2b3c в тексте — не тег, как при загрузке заметок и в редакторе (notes_md.body_tags)."""
    (tmp_path / "Цвета.md").write_text("Фон #fff, рамка #1a2b3c, тема #идея", encoding="utf-8")
    assert notes(obsidian.read(tmp_path))["Цвета.md"].tags == ["идея"]


def test_a_folder_without_notes_is_its_own_problem(tmp_path):
    """Папка без .md — свой код (migration_empty), у которого на экране своя фраза, а не английская подробность."""
    from amemo.service.problems import to_problem

    (tmp_path / "pic.png").write_bytes(b"\x89PNG")
    with pytest.raises(MigrationError) as e:
        obsidian.read(tmp_path)
    assert (to_problem(e.value).status, to_problem(e.value).code) == (422, "migration_empty")
