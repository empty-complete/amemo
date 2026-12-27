"""Заметки Markdown (amemo/notes_md.py): .md по папкам, объект — такая же заметка, файлы источников под исходными
именами, шапка с amemo_id, ссылки [[путь|название]], значения таблицей, связи; выгрузка через api.bundle_export."""
import json
import os
import zipfile
from pathlib import Path

import pytest

from amemo import api, bundle, check, db, folders, notes_md, records
from amemo.check import Proposal
from amemo.records import Item
from check_support import atom, entity, source_md, value

PACKS = Path(__file__).with_name("packs")
PERSON = "person:alice"


@pytest.fixture
def world(pg, monkeypatch, store, docs):
    """Датчик, параметр о нём с источником-заметкой и значением, своя заметка в папке со ссылкой на параметр."""
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(PACKS / "ontology")]))
    db.prepare(pg)
    r = check.submit(pg, store, docs, [
        Proposal("atom", entity("@s", cls="sensor")),
        Proposal("atom", atom("@m", kind="parameter", about=["@s"], tags=["shared"],
                              sources=[source_md("заметка.md", "Масса 3 кг")],
                              content={"values": [value("mass", 3, "kg")]})),
        Proposal("atom", atom("@n", kind="note", body={"ru": "Общая заметка.\n\nВторой абзац."}, basis="author",
                              tags=["shared"], sources=None)),
    ], links=[{"rel": "see_also", "src": "@n", "dst": "@m"}], agent=PERSON)
    assert r.state == "approved", r.report
    refs = {rec["label"]: f"atm:{rec['record_id']}" for rec in r.records}
    note = refs["@n"]                      # ключ ответа check.submit — @имя записи в пачке
    folders.move(pg, note, "Проекты/Кампус", agent=PERSON)
    return pg, refs, note


def read(path: Path) -> dict[str, str]:
    with zipfile.ZipFile(path) as z:
        return {n: z.read(n).decode("utf-8") if n.endswith((".md", ".json")) else z.read(n) for n in z.namelist()}


def test_notes_by_folders_with_sources_and_links(world, store, tmp_path):
    pg, refs, note = world
    out = tmp_path / "notes.zip"
    m = notes_md.export(pg, store=store, out=out, selection=bundle.Selection(tags=("shared",)), agent=PERSON)
    assert m["format"] == notes_md.FORMAT and m["counts"] == {"notes": 3, "files": 1}
    files = read(out)
    # заметка — в своей папке, объект без папки — в корне, как заметка, файл источника — под исходным именем
    note_path = "Проекты/Кампус/Кронштейн крепится к закладной анкером (n).md"
    param_path = "Кронштейн крепится к закладной анкером (m).md"
    assert {note_path, param_path, "Документ s.md", "Источники/заметка.md", notes_md.MANIFEST} <= set(files)
    assert not [n for n in files if n.startswith(("Объекты/", "Objects/"))]
    assert 'kind: "sensor"' in files["Документ s.md"] and "class:" not in files["Документ s.md"]
    text = files[note_path]
    head, body = text.split("---\n", 2)[1:]
    assert f'amemo_id: "{note}"' in head and 'kind: "note"' in head and 'tags: ["shared"]' in head
    assert body.lstrip().startswith("Общая заметка.\n\nВторой абзац.")
    assert "- see_also: [[Кронштейн крепится к закладной анкером (m)|Кронштейн крепится к закладной анкером (m)]]" \
        in body
    param = files[param_path]
    assert 'about: ["[[Документ s|Документ s]]"]' in param
    assert "| mass | 3 | kg |" in param
    assert "- [[Источники/заметка.md]] — «Масса 3 кг»" in param
    assert json.loads(files[notes_md.MANIFEST])["counts"]["notes"] == 3


def test_same_names_and_unsafe_signs():
    names = notes_md._Names()
    assert names.place("А", "Б", ".md") == "А/Б.md"
    assert names.place("А", "б", ".md") == "А/б (2).md"                 # без учёта регистра, как в Windows
    assert notes_md._safe('Нагрузка: w0 / 2 "ветер" [зона #1]?', "x") == "Нагрузка w0 2 ветер зона 1"
    assert notes_md._safe("  ...  ", "запасное") == "запасное"


def test_api_markdown_format(world, store, tmp_path):
    pg, refs, note = world
    made = api.bundle_export(pg, store, tmp_path / "state", agent=PERSON, owner="o", selection={"tags": ["shared"]},
                             with_files=False, notes_format="markdown")
    assert made["summary"]["format"] == notes_md.FORMAT and made["summary"]["counts"]["files"] == 0
    with pytest.raises(api.BadRequest):
        api.bundle_export(pg, store, tmp_path / "state", agent=PERSON, owner="o", selection={},
                          notes_format="markdown", anthology=True)
    with pytest.raises(api.BadRequest):
        api.bundle_export(pg, store, tmp_path / "state", agent=PERSON, owner="o", selection={}, notes_format="pdf")


def test_parse_front_matter_title_and_generated_sections():
    note = notes_md.parse('---\ntitle: "Своё"\ntags: [Работа, "#наука", "объект:x"]\n---\n# Не заголовок\nТекст', "f")
    assert note["title"] == "Своё" and note["tags"] == ["Работа", "наука"] and note["body"].startswith("# Не")
    assert notes_md.parse("# Заголовок\n\nТекст", "f")["title"] == "Заголовок"
    assert notes_md.parse("Просто текст", "Имя файла")["title"] == "Имя файла"
    assert notes_md.parse("---\n: : кривая\n---\nТекст", "f") == {"meta": {}, "title": "f", "body": "Текст", "tags": [],
                                                                 "cut": None, "tail": "", "typed": False,
                                                                 "description": None}
    exported = '---\namemo_id: "atm:x"\n---\n\nТело.\n\n## Источники\n\n- [[Источники/a.md]]\n'
    assert notes_md.parse(exported, "f")["body"] == "Тело."


def test_a_persons_own_sources_section_survives_the_marker():
    """Выгрузка ставит метку перед тем, что дописала сама: повторная загрузка режет только по ней, и свой раздел
    «## Источники» в тексте остаётся. У старой выгрузки без метки режет первый такой заголовок, а хвост текста
    записи сохраняет split_generated."""
    own = "Вывод.\n\n## Источники\n\n- Иванов, 2019\n\n## Дальше\n\nМысль."
    exported = f'---\namemo_id: "atm:x"\n---\n\n{own}\n\n{notes_md.MARK}\n\n## Связи\n\n- see_also: [[Другая]]\n'
    note = notes_md.parse(exported, "f")
    assert note["body"] == own and note["cut"] == "marker"
    old = notes_md.parse(f'---\namemo_id: "atm:x"\n---\n\n{own}\n', "f")
    assert old["body"] == "Вывод." and old["cut"] == "heading"
    assert old["tail"].startswith("## Источники") and old["tail"].endswith("Мысль.")
    head, tail = notes_md.split_generated(own)
    assert head.strip() == "Вывод." and tail.startswith("## Источники")
    # text a person typed below the marker is not brought in, and the import says so
    assert not note["typed"]
    typed = notes_md.parse(exported + "\nДописано в Obsidian.\n", "f")
    assert typed["typed"] and typed["body"] == own
    # the marker counts the lines the export wrote: a typed list, task or table is caught too
    head = '---\namemo_id: "atm:x"\n---\n\nТекст\n\n'
    links = f"{notes_md.mark(2)}\n\n## Связи\n\n- see_also: [[Другая]]\n"
    assert not notes_md.parse(head + links, "f")["typed"]
    assert notes_md.parse(head + links + "- [ ] Позвонить Ивану\n", "f")["typed"]
    assert notes_md.parse(head + f"{notes_md.mark(0)}\n\n| a | b |\n", "f")["typed"]
    formula = notes_md.parse(f'---\namemo_id: "atm:x"\n---\n\nТекст\n\n{notes_md.MARK}\n\n## Формула\n\n$$\nx = 1\n$$\n', "f")
    assert not formula["typed"]


def test_round_trip_and_obsidian_vault(world, store, docs, tmp_path):
    """Выгруженные заметки обратно: без правок — без изменений; правка текста — новая ревизия той же записи;
    заметки хранилища Obsidian — новые записи в папках по пути, .obsidian пропускается."""
    pg, refs, note = world
    out = tmp_path / "notes.zip"
    notes_md.export(pg, store=store, out=out, selection=bundle.Selection(tags=("shared",)), agent=PERSON)
    root = tmp_path / "up"
    with zipfile.ZipFile(out) as z:
        z.extractall(root)
    assert notes_md.is_notes(root) and notes_md.inspect(root)["counts"] == {"notes": 3, "with_id": 3}
    plan = notes_md.import_(pg, store, docs, root, agent=PERSON, dry_run=True)
    assert plan["counts"] == {"new": 0, "changed": 0, "same": 3, "skipped": 0}
    path = root / "Проекты/Кампус/Кронштейн крепится к закладной анкером (n).md"
    path.write_text(path.read_text(encoding="utf-8").replace("Общая заметка.", "Общая заметка, правка."),
                    encoding="utf-8")
    vault = root / "Входящие"
    vault.mkdir()
    (vault / "Идея.md").write_text("---\ntags: [наука]\n---\nМысль из Obsidian.", encoding="utf-8")
    (root / ".obsidian").mkdir()
    (root / ".obsidian" / "workspace.md").write_text("служебное", encoding="utf-8")
    done = notes_md.import_(pg, store, docs, root, agent=PERSON, dry_run=False)
    assert done["counts"] == {"new": 1, "changed": 1, "same": 2, "skipped": 0} and done["changeset_id"]
    row = pg.execute("SELECT r.payload->'body'->>'ru' FROM atom_current r WHERE r.atom_id = %s",
                     (note.split(":", 1)[1],)).fetchone()
    assert row[0].startswith("Общая заметка, правка.")
    idea = pg.execute("SELECT a.folder, r.payload->>'kind', r.payload->'tags' FROM atom a "
                      "JOIN atom_current r ON r.atom_id = a.id WHERE r.payload->'label'->>'ru' = 'Идея'").fetchone()
    assert idea == ("Входящие", "note", ["наука"])


def test_upload_keeps_tag_spelling_and_reads_new_body_tags(pg, monkeypatch, store, docs, tmp_path):
    """Теги загрузки — в написании пула, без перевода в строчные; #теги текста вне кода и цветов — тоже теги;
    выгруженная заметка обратно без правок — без новой ревизии, даже если в её тексте есть #слово не из тегов."""
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(PACKS / "ontology")]))
    db.prepare(pg)
    body = "Текст #Работа и #Старое.\n\n```c\n#include <x>\n```"
    r = check.submit(pg, store, docs, [
        Proposal("atom", atom("@n", kind="note", body={"ru": body}, basis="author", tags=["Работа"], sources=None)),
    ], links=[], agent=PERSON)
    assert r.state == "approved", r.report
    out = tmp_path / "notes.zip"
    notes_md.export(pg, store=store, out=out, selection=bundle.Selection(tags=("Работа",)), agent=PERSON)
    root = tmp_path / "up"
    with zipfile.ZipFile(out) as z:
        z.extractall(root)
    assert notes_md.import_(pg, store, docs, root, agent=PERSON, dry_run=True)["counts"] == \
        {"new": 0, "changed": 0, "same": 1, "skipped": 0}
    (root / "Новая.md").write_text("---\ntags: [работа]\n---\nМысль #Наука, `#код`, цвет #fff, https://a.io/#b",
                                   encoding="utf-8")
    done = notes_md.import_(pg, store, docs, root, agent=PERSON, dry_run=False)
    assert done["counts"] == {"new": 1, "changed": 0, "same": 1, "skipped": 0}
    tags = pg.execute("SELECT r.payload->'tags' FROM atom_current r WHERE r.payload->'label'->>'ru' = 'Новая'"
                      ).fetchone()[0]
    assert tags == ["Работа", "Наука"]


def test_one_upload_gives_one_spelling_per_tag(pg, monkeypatch, store, docs, tmp_path):
    """Пул пуст: две новые заметки одной загрузки с «Работа» и «работа» получают одно написание — первое в загрузке."""
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(PACKS / "ontology")]))
    db.prepare(pg)
    root = tmp_path / "up"
    root.mkdir()
    (root / "1.md").write_text("---\ntags: [Работа]\n---\nПервая", encoding="utf-8")
    (root / "2.md").write_text("Вторая #работа", encoding="utf-8")
    done = notes_md.import_(pg, store, docs, root, agent=PERSON, dry_run=False)
    assert done["counts"]["new"] == 2
    tags = pg.execute("SELECT r.payload->'label'->>'ru', r.payload->'tags' FROM atom_current r ORDER BY 1").fetchall()
    assert tags == [("1", ["Работа"]), ("2", ["Работа"])]


def test_header_tags_differing_only_in_case_are_one_tag():
    assert notes_md.parse("---\ntags: [Работа, работа, Наука]\n---\nТекст", "x")["tags"] == ["Работа", "Наука"]


def test_an_unchanged_upload_of_a_retired_record_gets_no_revision(pg, monkeypatch, store, docs, tmp_path):
    """Теги самой записи не переписываются по пулу: пул без выведенных записей дал бы «работа» вместо «Работа»."""
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(PACKS / "ontology")]))
    db.prepare(pg)
    old = records.commit(pg, [Item("atom", {"kind": "note", "label": {"ru": "Старая"}, "body": {"ru": "Текст."},
                                            "tags": ["Работа"]})],
                         agent=PERSON).revisions[0].record_id
    records.commit(pg, [Item("atom", {"kind": "note", "label": {"ru": "Живая"}, "tags": ["работа"]})], agent=PERSON)
    out = tmp_path / "notes.zip"
    notes_md.export(pg, store=store, out=out, selection=bundle.Selection(refs=(f"atm:{old}",)), agent=PERSON)
    pg.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (old,))
    root = tmp_path / "up"
    with zipfile.ZipFile(out) as z:
        z.extractall(root)
    assert notes_md.import_(pg, store, docs, root, agent=PERSON, dry_run=True)["counts"] == \
        {"new": 0, "changed": 0, "same": 1, "skipped": 0}


def test_a_deviation_leaves_with_what_was_decided_and_its_edit_comes_back(pg, store, docs, tmp_path):
    db.prepare(pg)
    made = records.commit(pg, [Item("atom", {"kind": "deviation", "label": {"ru": "Анкер"},
                                            "summary_plain": {"ru": "Заменили."}, "body": {"ru": "Не держит."},
                                            "description": {"ru": "Поставили М12."}})], agent=PERSON)
    out = tmp_path / "notes.zip"
    notes_md.export(pg, store=store, out=out, agent=PERSON,
                    selection=bundle.Selection(refs=(f"atm:{made.revisions[0].record_id}",)))
    root = tmp_path / "up"
    with zipfile.ZipFile(out) as z:
        z.extractall(root)
    [file] = root.glob("*.md")
    text = file.read_text(encoding="utf-8")
    assert "Не держит.\n\n<!-- amemo: generated below: 3 -->\n\n## Решили\n\nПоставили М12.\n" in text

    def counts():
        return notes_md.import_(pg, store, docs, root, agent=PERSON, dry_run=True)["counts"]
    assert counts() == {"new": 0, "changed": 0, "same": 1, "skipped": 0}
    file.write_text(text.replace("М12", "М14"), encoding="utf-8")
    assert counts() == {"new": 0, "changed": 1, "same": 0, "skipped": 0}


def test_object_is_an_ordinary_note_in_its_folder(pg, store, tmp_path):
    db.prepare(pg)
    made = records.commit(pg, [Item("atom", {"kind": "project", "label": {"ru": "Альфа"}})], agent=PERSON)
    ref = f"atm:{made.revisions[0].record_id}"
    folders.move(pg, ref, "Проекты", agent=PERSON)
    out = tmp_path / "notes.zip"
    manifest = notes_md.export(pg, store=store, out=out, selection=bundle.Selection(refs=(ref,)), agent=PERSON,
                               with_files=False)
    files = read(out)
    assert "Проекты/Альфа.md" in files and not [n for n in files if n.startswith(("Объекты/", "Objects/"))]
    text = files["Проекты/Альфа.md"]
    assert f'amemo_id: "{ref}"' in text and 'kind: "project"' in text and "class:" not in text
    assert manifest["counts"] == {"notes": 1, "files": 0}
