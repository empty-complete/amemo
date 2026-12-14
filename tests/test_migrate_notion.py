"""Источник Notion (amemo/migrate/notion.py) без базы: образец tests/fixtures/notion-export — вложенные страницы,
база с CSV (и _all.csv), строки с Tags / Теги, вложения с ссылкой и без, ссылка с %-кодированной кириллицей,
ссылка на удалённую страницу и на CSV базы, встраивания, ссылка внутри кода. Выгрузка по частям (внешний zip с
Part-N.zip) читается как одна; id убирается из названий, папок и имени кристалла."""
import shutil
import zipfile
from pathlib import Path

import pytest

from amemo import bundle
from amemo.migrate import MigrationError, notion

FIXTURE = Path(__file__).parent / "fixtures" / "notion-export"
P = "Проекты 1a2b3c4d5e6f40718293a4b5c6d7e8f9"
K = "Кампус 2b3c4d5e6f70418293a4b5c6d7e8f9a0"
R = "Расчёт ветра 3c4d5e6f7081429384a5b6c7d8e9fa01"
D = "Задачи 4d5e6f708192434495a6b7c8d9eafb12"
I = "Входящие 708192a3b4c5467798d9eafb0c1d2e45"     # noqa: E741
ROW = f"{P}/{D}/Проверить снег 5e6f708192a3445596b7c8d9eafb0c23.md"
ROW2 = f"{P}/{D}/Заказать стекло 6f708192a3b4456697c8d9eafb0c1d34.md"


@pytest.fixture
def export(tmp_path) -> Path:
    return Path(shutil.copytree(FIXTURE, tmp_path / "Export-5f1e"))


def notes(source) -> dict:
    return {n.path: n for n in source.notes}


def parts(export: Path, dest: Path) -> Path:
    """Внешний zip из двух частей: «Проекты» в первой, «Входящие» во второй."""
    files = sorted(f for f in export.rglob("*") if f.is_file())
    groups = ([f for f in files if not f.relative_to(export).as_posix().startswith(I)],
              [f for f in files if f.relative_to(export).as_posix().startswith(I)])
    dest.mkdir()
    for n, group in enumerate(groups, 1):
        with zipfile.ZipFile(dest / f"Export-5f1e-Part-{n}.zip", "w") as z:
            for f in group:
                z.write(f, f.relative_to(export).as_posix())
    outer = dest / "Export-5f1e.zip"
    with zipfile.ZipFile(outer, "w") as z:
        for n in (1, 2):
            z.write(dest / f"Export-5f1e-Part-{n}.zip", f"Export-5f1e-Part-{n}.zip")
    return outer


def test_the_sample_export_is_read_whole(export, tmp_path):
    source = notion.read(export, tmp_path / "work", name=export.name)
    assert source.kind == "notion" and source.name == "Notion"          # «Export-…» — не имя
    assert sorted(notes(source)) == [f"{I}.md", f"{P}.md", ROW2, ROW, f"{P}/{K}.md", f"{P}/{K}/{R}.md"]
    assert source.unsupported == {"database": 1, "embed": 2}             # _all.csv — та же база
    assert source.dangling == [
        (f"{I}.md", "[Старое](Старое%208192a3b4c5d6478899eafb0c1d2e3f56.md)"),
        (f"{P}.md", f"[Задачи]({P.replace(' ', '%20')}/{D.replace(' ', '%20')}.csv)")]
    assert sorted(a.path for a in source.attachments) == [f"{I}/лишний.txt", f"{I}/отчёт.pdf", f"{P}/{K}/{R}/схема.png"]
    assert source.unused == [f"{I}/лишний.txt"]
    assert source.warnings == []


def test_titles_folders_without_ids_and_the_crystal_name(export, tmp_path):
    found = notes(notion.read(export, tmp_path / "work"))
    assert {p: (n.title, n.folder) for p, n in found.items()} == {
        f"{I}.md": ("Входящие", None), f"{P}.md": ("Проекты", None), f"{P}/{K}.md": ("Кампус", "Проекты"),
        f"{P}/{K}/{R}.md": ("Расчёт ветра", "Проекты/Кампус"), ROW: ("Проверить снег", "Проекты/Задачи"),
        ROW2: ("Заказать стекло", "Проекты/Задачи")}
    assert not found[f"{P}.md"].body.startswith("#")                     # «# Проекты» — название, не текст
    assert found[f"{P}.md"].hash.startswith("sha256:") and found[f"{P}.md"].created is None
    assert notion.read(export / P, tmp_path / "w2", name=P).name == "Проекты"
    assert notion.clean(f"{D}_all") == "Задачи" and notion.clean("Без id") == "Без id"


def test_database_rows_keep_properties_and_tags(export, tmp_path):
    found = notes(notion.read(export, tmp_path / "work"))
    row = found[ROW]
    assert row.tags == ["снег", "расчёт"]
    assert row.body.startswith("- Tags: снег, расчёт\n- Статус: Готово\n- Срок: 15 января 2024\n\nПроверить мешки")
    assert found[ROW2].tags == ["закупка"]
    assert found[ROW2].body == "- Теги: закупка\n- Статус: В работе\n\nТриплекс 8 мм."
    assert found[f"{P}/{K}.md"].tags == []                     # не строка базы: «Корпуса А и Б.» — не свойство


def test_links_become_wikilinks_and_attachments_stay(export, tmp_path):
    found = notes(notion.read(export, tmp_path / "work"))
    inbox = found[f"{I}.md"]
    assert [(lk.target, lk.label) for lk in inbox.links] == [(f"{P}/{K}.md", "кампус"), (None, "Старое")]
    assert "Ссылка с кириллицей: [[Кампус|кампус]]" in inbox.body            # %D0%9F… раскрыт
    assert inbox.attachments == [f"{I}/отчёт.pdf"] and f"({I.replace(' ', '%20')}/отчёт.pdf)" in inbox.body
    assert "https://www.youtube.com/watch?v=abc" in inbox.body and "[почту](mailto:team@example.org)" in inbox.body
    wind = found[f"{P}/{K}/{R}.md"]
    assert wind.links[0].target == f"{P}.md" and "Назад к [[Проекты|проектам]]." in wind.body
    assert wind.attachments == [f"{P}/{K}/{R}/схема.png"]
    campus = found[f"{P}/{K}.md"]
    assert [lk.target for lk in campus.links] == [f"{P}/{K}/{R}.md"]      # [не ссылка](Нет.md) — в коде
    assert "[[Расчёт ветра]]" in campus.body and "[не ссылка](Нет.md)" in campus.body


def test_an_export_in_parts_reads_as_one(export, tmp_path):
    outer = parts(export, tmp_path / "zips")
    unpacked = bundle.unpack(outer, tmp_path / "upload")
    work = tmp_path / "work"
    source = notion.read(unpacked, work, name=None)
    whole = notion.read(export, tmp_path / "w2")
    assert {n.path: n.hash for n in source.notes} == {n.path: n.hash for n in whole.notes}
    assert source.unsupported == whole.unsupported and len(source.attachments) == 3
    marker = (work / "notion.parts").read_text(encoding="utf-8")
    (work / "notion" / f"{I}.md").write_text("# Подмена\n", encoding="utf-8")     # второе чтение не распаковывает
    assert notes(notion.read(unpacked, work))[f"{I}.md"].title == "Подмена"
    assert (work / "notion.parts").read_text(encoding="utf-8") == marker


def test_deep_pages_keep_their_folders_and_no_pages_is_an_error(tmp_path):
    root = tmp_path / "deep"
    here = root
    for n in range(10):
        (here / f"Уровень{n} {n:032x}.md").parent.mkdir(parents=True, exist_ok=True)
        (here / f"Уровень{n} {n:032x}.md").write_text(f"# Уровень {n}\n", encoding="utf-8")
        here = here / f"Уровень{n} {n:032x}"
    found = notes(notion.read(root, tmp_path / "work"))
    deepest = next(n for n in found.values() if n.title == "Уровень 9")
    assert deepest.folder == "/".join(f"Уровень{n}" for n in range(9))    # writer.place кладёт глубже 8 в восьмую
    (tmp_path / "empty").mkdir()
    with pytest.raises(MigrationError, match="no Notion pages"):
        notion.read(tmp_path / "empty", tmp_path / "work")
