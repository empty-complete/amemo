"""Копия по нажатию (литература, lit-10a; спецификация, раздел 6.7): П6.15, П6.16; раскладка digest хранилища."""
import shutil

import pytest

from amemo import copies, moved, objects, places
from amemo.ocfl_store import ObjectStore
from samples import make_pdf

PAGE = "<p>Отчёт об испытаниях стеклопакета: сопротивление теплопередаче, точка росы, нагрузки.</p>"


def _add(pg, store, file):
    return objects.add_file(pg, store, file, agent="person:ann").version


def _digest(data: bytes) -> str:
    import hashlib
    return "sha256:" + hashlib.sha256(data).hexdigest()


def test_digest_layout_keeps_one_object_per_fingerprint_and_drops_it(tmp_path):
    """Без базы: объект sha256:<hex> с одной версией; повтор ничего не пишет; drop убирает его целиком."""
    store = ObjectStore(tmp_path / "objects")
    store.init(create=True)
    src = tmp_path / "a.pdf"
    src.write_bytes(b"%PDF-1.4 bytes")
    digest = _digest(src.read_bytes())
    store.keep_digest(src, "a.pdf", digest, user="person:ann", message="keep")
    store.keep_digest(src, "a.pdf", digest, user="person:ann", message="keep")
    got = store.digest_content(digest)
    assert got is not None and got.read_bytes() == src.read_bytes()
    assert store.head(digest) == 1
    src.write_bytes(b"other")
    other = _digest(b"%PDF-1.4 other")
    with pytest.raises(Exception):
        store.keep_digest(src, "a.pdf", other, user="person:ann", message="keep")     # the bytes do not match
    assert store.digest_content(other) is None
    assert store.drop(digest) and store.digest_content(digest) is None and not store.drop(digest)


def test_p6_15_version_3_is_kept_without_1_and_2_and_two_documents_share_one_copy(pg, store, tmp_path):
    from amemo import db
    db.prepare(pg)              # a base of a person keeps files in place: versions 1 and 2 edited away are no lost copy
    file = make_pdf(tmp_path / "work" / "отчёт.pdf", [PAGE])
    v1 = _add(pg, store, file)
    for text in ("<p>Вторая редакция отчёта.</p>", "<p>Третья редакция отчёта, итог.</p>"):
        make_pdf(file, [text])
        moved.new_version(pg, store, v1.object_id, file, agent="person:ann")
    n = pg.execute("SELECT max(n) FROM object_version WHERE object_id = %s", (v1.object_id,)).fetchone()[0]
    assert n == 3
    assert copies.keep(pg, store, v1.object_id, 3, by="person:ann") == {"state": "copy"}
    assert objects.file_state(pg, store, v1.object_id, 3) == "copy"
    assert objects.file_state(pg, store, v1.object_id, 1) != "copy"
    digest = pg.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = 3",
                        (v1.object_id,)).fetchone()[0]
    assert pg.execute("SELECT layout, origin, kept_by FROM object_copy WHERE digest = %s",
                      (digest,)).fetchone() == ("digest", "press", "person:ann")
    # the same bytes under a second document: one copy, no second store object
    twin = tmp_path / "twin" / "копия.pdf"
    twin.parent.mkdir()
    shutil.copyfile(file, twin)
    pg.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES "
               "('0193b7c2-5e1a-7d40-9f2e-00000000beef', 'file', 'копия.pdf', now())")
    pg.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) VALUES "
               "('0193b7c2-5e1a-7d40-9f2e-00000000beef', 'file', 1, %s, %s, now())", (digest, twin.stat().st_size))
    assert objects.file_state(pg, store, "0193b7c2-5e1a-7d40-9f2e-00000000beef", 1) == "copy"
    assert copies.keep(pg, store, "0193b7c2-5e1a-7d40-9f2e-00000000beef", 1, by="person:ann") == {"state": "copy"}
    assert pg.execute("SELECT count(*) FROM object_copy").fetchone()[0] == 1
    # later versions of a kept document are kept too (6.7)
    make_pdf(file, ["<p>Четвёртая редакция.</p>"])
    four = moved.new_version(pg, store, v1.object_id, file, agent="person:ann")
    assert objects.file_state(pg, store, v1.object_id, four) == "copy"


def test_p6_16_remove_is_refused_when_nowhere_else_in_amemo_folders_temp_or_trash_and_when_the_file_changed(
        pg, store, tmp_path, monkeypatch):
    monkeypatch.setattr(places, "TEMP_ROOTS", (tmp_path / "tmp",))
    monkeypatch.setattr(places, "AMEMO_ROOTS", [tmp_path / "state"])
    file = make_pdf(tmp_path / "work" / "скан.pdf", [PAGE])
    v = _add(pg, store, file)
    copies.keep(pg, store, v.object_id, v.n, by="person:ann")
    data = file.read_bytes()
    # the only other place is gone: refused
    file.unlink()
    with pytest.raises(copies.CopyError) as e:
        copies.forget(pg, store, v.object_id, v.n, by="person:ann")
    assert e.value.code == "copy_nowhere"
    # in amemo's state folder, a temporary folder or a trash it does not count
    for where in (tmp_path / "state" / "x" / "скан.pdf", tmp_path / "tmp" / "скан.pdf",
                  tmp_path / "home" / ".Trash" / "скан.pdf"):
        where.parent.mkdir(parents=True, exist_ok=True)
        where.write_bytes(data)
        places.note(pg, v.object_id, v.n, where, added_by="person:ann", at=objects._now())
        with pytest.raises(copies.CopyError) as e:
            copies.forget(pg, store, v.object_id, v.n, by="person:ann")
        assert e.value.code == "copy_nowhere"
    # a place that counts but whose file changed at the same moment: still refused, the copy stays
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(data)
    places.note(pg, v.object_id, v.n, file, added_by="person:ann", at=objects._now())
    file.write_bytes(data[:-1] + b"!")
    with pytest.raises(copies.CopyError) as e:
        copies.forget(pg, store, v.object_id, v.n, by="person:ann")
    assert e.value.code == "copy_nowhere"
    assert objects.file_state(pg, store, v.object_id, v.n) == "copy"
    # the same bytes back in place: the copy goes, the row with it
    file.write_bytes(data)
    assert copies.forget(pg, store, v.object_id, v.n, by="person:ann") == {"state": "in_place"}
    assert pg.execute("SELECT count(*) FROM object_copy").fetchone()[0] == 0


def test_earlier_copies_are_noted_and_counted(pg, store, tmp_path):
    """Копия прежней раскладки (0.1.0a18) читается, записывается строкой before и считается (П6.17, часть 10a)."""
    file = make_pdf(tmp_path / "docs" / "старый.pdf", [PAGE])
    v = _add(pg, store, file)
    store.init(create=True)
    store.add_version(v.object_id, 1, file, "старый.pdf", v.digest, user="person:ann", message="amemo 0.1.0a18")
    pg.execute("DELETE FROM object_copy")
    file.unlink()
    assert objects.file_state(pg, store, v.object_id, 1) == "copy"
    assert copies.note_existing(pg, store) == 1
    assert pg.execute("SELECT layout, origin FROM object_copy").fetchone() == ("object", "before")
    assert copies.counts(pg)["files"] == 1 and copies.counts(pg)["bytes"] > 0
    assert copies.note_existing(pg, store) == 0


def test_p6_17_settings_count_and_preview_before_remove_copies(pg, store, tmp_path, monkeypatch):
    """П6.17 (lit-10b): «Копии: 2 файла, …»; перед «Убрать копии» — сколько уйдёт, скольких больше нигде нет и на каких
    дисках останутся файлы."""
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    here = make_pdf(tmp_path / "work" / "на-месте.pdf", [PAGE])
    gone = make_pdf(tmp_path / "work" / "ушёл.pdf", ["<p>Акт приёмки узла примыкания к перекрытию.</p>"])
    a, b = _add(pg, store, here), _add(pg, store, gone)
    copies.keep(pg, store, a.object_id, a.n, by="person:ann")
    copies.keep(pg, store, b.object_id, b.n, by="person:ann")
    gone.unlink()
    got = copies.counts(pg)
    assert got["files"] == 2 and got["bytes"] >= here.stat().st_size
    assert copies.preview(pg, store) == {"will": 1, "nowhere": 1, "drives": [copies.drive(here)]}
