"""Общее для новых источников (спецификация 2026-12-14-amemo-migration-notion-evernote-design): части выгрузки
распаковываются с проверками архива и общими пределами (migrate.unpack_parts), дополнительные поля происхождения
источника (Note.origin) попадают в provenance записи и проходят схему."""
import zipfile

import pytest

from amemo import bundle, model_v1
from amemo.migrate import MigrationError, Note, unpack_parts, writer


def test_parts_merge_into_one_folder(tmp_path):
    for n, name in ((1, "Страница.md"), (2, "Папка/Файл.txt")):
        with zipfile.ZipFile(tmp_path / f"Export-Part-{n}.zip", "w") as z:
            z.writestr(name, f"часть {n}")
    unpack_parts([tmp_path / "Export-Part-1.zip", tmp_path / "Export-Part-2.zip"], tmp_path / "out")
    assert sorted(p.relative_to(tmp_path / "out").as_posix() for p in (tmp_path / "out").rglob("*") if p.is_file()) \
        == ["Папка/Файл.txt", "Страница.md"]


def test_a_harmful_part_is_refused(tmp_path, monkeypatch):
    bad = tmp_path / "Export-Part-1.zip"
    with zipfile.ZipFile(bad, "w") as z:
        z.writestr("../вне.md", "# Вне\n")
    with pytest.raises(MigrationError, match="not allowed"):
        unpack_parts([bad], tmp_path / "out")
    assert not (tmp_path / "вне.md").exists() and not (tmp_path / "out").exists()
    big = tmp_path / "Export-Part-2.zip"
    with zipfile.ZipFile(big, "w") as z:
        z.writestr("a.md", "# A\n" * 20)                    # 80 байт: одна часть в пределе, две вместе — нет
    monkeypatch.setattr(bundle, "MAX_UNPACKED", 100)
    unpack_parts([big], tmp_path / "out1")
    with pytest.raises(MigrationError) as e:
        unpack_parts([big, big], tmp_path / "out2")
    assert e.value.code == "too_large" and not (tmp_path / "out2").exists()


def test_origin_fields_go_into_the_provenance():
    digest = "sha256:" + "0" * 64
    note = Note(path="Блокнот/- A", title="A", body="текст", hash=digest,
                origin={"import_url": "https://example.org/a", "import_author": "Анна"})
    provenance = writer.payload(note, "evernote")["provenance"]
    assert provenance == {"import_url": "https://example.org/a", "import_author": "Анна", "import_source": "evernote",
                          "import_path": "Блокнот/- A", "import_hash": digest}
    model_v1.Provenance.model_validate(provenance)
    assert "import_url" not in writer.payload(Note(path="b", title="B", body="", hash=digest), "obsidian")["provenance"]
