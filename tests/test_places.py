"""Места файлов (lit-3): вид места раздела 6.4, одна живая строка на вид и ключ, место по отпечатку, быстрая
проверка размера и времени. Тесты идут только в CI."""
import os
import shutil

import psycopg
import pytest

from amemo import objects, places
from amemo.ids import uuid7
from test_service_write import MD

pytest_plugins = ["test_service_write"]          # фикстура kb

PERSON = "person:ann"


# --- раздел 6.4: формы места таблицей ---

FORMS = [
    # (путь, сторона, дистрибутив) → (host, value, key)
    (r"C:\Docs\A.pdf", "win", None, ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),
    ("c:/Docs/A.pdf", "win", None, ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),
    (r"C:\Docs\..\Docs\.\A.pdf", "win", None, ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),
    ("/mnt/c/Docs/A.pdf", "wsl", "Ubuntu", ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),
    (r"\\srv\share\A.pdf", "win", None, ("win", "//srv/share/A.pdf", "//srv/share/a.pdf")),
    ("/home/me/a.pdf", "wsl", "Ubuntu", ("wsl", "Ubuntu:/home/me/a.pdf", "Ubuntu:/home/me/a.pdf")),
    (r"\\wsl.localhost\Ubuntu\home\me\a.pdf", "win", None, ("wsl", "Ubuntu:/home/me/a.pdf", "Ubuntu:/home/me/a.pdf")),
    (r"\\wsl$\Ubuntu\home\me\a.pdf", "win", None, ("wsl", "Ubuntu:/home/me/a.pdf", "Ubuntu:/home/me/a.pdf")),
    ("/home/me/A.pdf", "posix", None, ("posix", "/home/me/A.pdf", "/home/me/A.pdf")),
    ("/home/me/./x/../A.pdf", "posix", None, ("posix", "/home/me/A.pdf", "/home/me/A.pdf")),
    # NFC: «й» из двух знаков (macOS, архивы) — тот же вид, что из одного
    ("C:/Docs/\u0438\u0306.pdf", "win", None, ("win", "C:/Docs/\u0439.pdf", "c:/docs/\u0439.pdf")),
]


@pytest.mark.parametrize("path, side, distro, expected", FORMS, ids=[f[0] for f in FORMS])
def test_forms_of_a_place(path, side, distro, expected):
    assert places.form(path, side=side, distro=distro) == places.Form(*expected)


@pytest.mark.parametrize("path, side", [("Docs/A.pdf", "win"), ("Docs/A.pdf", "posix"), ("a.pdf", "wsl"),
                                        ("", "posix"), ("/a\0b", "posix")])
def test_a_place_needs_an_absolute_path(path, side):
    with pytest.raises(ValueError):
        places.form(path, side=side, distro="Ubuntu")


PATHS = [
    # (host, value, сторона) → путь, который открывает процесс этой стороны
    ("win", "C:/Docs/A.pdf", "win", r"C:\Docs\A.pdf"),
    ("win", "C:/Docs/A.pdf", "wsl", "/mnt/c/Docs/A.pdf"),
    ("win", "C:/Docs/A.pdf", "posix", None),
    ("wsl", "Ubuntu:/home/me/a.pdf", "win", r"\\wsl.localhost\Ubuntu\home\me\a.pdf"),
    ("wsl", "Ubuntu:/home/me/a.pdf", "wsl", "/home/me/a.pdf"),
    ("wsl", "Debian:/home/me/a.pdf", "wsl", None),
    ("posix", "/home/me/a.pdf", "posix", "/home/me/a.pdf"),
    ("posix", "/home/me/a.pdf", "win", None),
]


@pytest.mark.parametrize("host, value, side, expected", PATHS, ids=[f"{p[0]}-{p[2]}" for p in PATHS])
def test_a_place_becomes_a_path_this_side_can_open(host, value, side, expected):
    assert places.path_of(host, value, side=side, distro="Ubuntu") == expected


# --- П4.3: вторая живая строка с тем же видом и ключом отклонена базой ---

def _version(kb, store, docs, path=MD):
    return objects.ingest(kb, store, docs, path, agent=PERSON)


def _insert(kb, version, key, *, gone=False):
    kb.execute("INSERT INTO object_place (id, object_id, n, kind, host, value, key, added_at, gone_at) "
               "VALUES (%s, %s, %s, 'path', 'win', %s, %s, now(), CASE WHEN %s THEN now() END)",
               (uuid7(), version.object_id, version.n, key.upper(), key, gone))


def test_a_second_live_place_with_the_same_kind_and_key_is_refused(kb, store, docs):
    version = _version(kb, store, docs)
    _insert(kb, version, "c:/docs/a.pdf")
    with pytest.raises(psycopg.errors.UniqueViolation):
        _insert(kb, version, "c:/docs/a.pdf")
    _insert(kb, version, "c:/docs/b.pdf")                        # другой ключ
    _insert(kb, version, "c:/docs/a.pdf", gone=True)              # ушедшее место живым не считается
    kb.execute("UPDATE object_place SET gone_at = now() WHERE key = 'c:/docs/a.pdf' AND gone_at IS NULL")
    _insert(kb, version, "c:/docs/a.pdf")                         # прежнее ушло — новое живое можно
    assert kb.execute("SELECT count(*) FROM object_place WHERE key = 'c:/docs/a.pdf' AND gone_at IS NULL"
                      ).fetchone()[0] == 1


@pytest.mark.parametrize("columns, values", [
    ("kind, host", "'path', NULL"),               # у пути сторона обязательна
    ("kind, host", "'zotero', 'win'"),            # у другого вида её нет
    ("kind, host", "'path', 'mac'"),              # стороны три
])
def test_place_constraints(kb, store, docs, columns, values):
    version = _version(kb, store, docs)
    with pytest.raises(psycopg.errors.CheckViolation):
        kb.execute(f"INSERT INTO object_place (id, object_id, n, {columns}, value, key, added_at) "
                   f"VALUES (%s, %s, %s, {values}, 'v', 'k', now())", (uuid7(), version.object_id, version.n))


# --- П6.1: те же байты по второму пути — место, а не версия и не карточка ---

def _counts(kb) -> tuple:
    return kb.execute("SELECT (SELECT count(*) FROM object), (SELECT count(*) FROM object_version), "
                      "(SELECT count(*) FROM atom)").fetchone()


def test_the_same_bytes_by_a_second_path_add_a_place_not_a_version(kb, store, docs):
    first = _version(kb, store, docs)
    before = _counts(kb)
    (docs / "Копии").mkdir()
    shutil.copyfile(docs / MD, docs / "Копии" / "узел.md")
    second = _version(kb, store, docs, "Копии/узел.md")
    assert (second.object_id, second.n, second.created) == (first.object_id, first.n, False)
    assert _counts(kb) == before
    rows = kb.execute("SELECT object_id, n, host, value FROM object_place WHERE gone_at IS NULL ORDER BY value"
                      ).fetchall()
    assert [(r[0], r[1]) for r in rows] == [(first.object_id, 1)] * 2
    assert {r[3] for r in rows} == {str((docs / MD).resolve()), str((docs / "Копии" / "узел.md").resolve())}
    assert {r[2] for r in rows} == {places.this_side()}
    _version(kb, store, docs, "Копии/узел.md")                     # ещё раз тот же путь — то же место
    assert kb.execute("SELECT count(*) FROM object_place").fetchone()[0] == 2
    assert not store.root.exists()


# --- П6.10: формы одного пути Windows и WSL — одно место; два пути одного файла — одно место ---

def test_windows_and_wsl_forms_of_one_path_are_one_place(kb, store, docs):
    version = _version(kb, store, docs)
    kb.execute("DELETE FROM object_place")
    file = docs / MD
    with kb.transaction():
        a = places.note(kb, version.object_id, 1, file, added_by=PERSON, at=objects._now(),
                        where=places.form(r"C:\Docs\Узел.md", side="win"))
        b = places.note(kb, version.object_id, 1, file, added_by=PERSON, at=objects._now(),
                        where=places.form("/mnt/c/Docs/Узел.md", side="wsl", distro="Ubuntu"))
        c = places.note(kb, version.object_id, 1, file, added_by=PERSON, at=objects._now(),
                        where=places.form("c:/docs/УЗЕЛ.md", side="win"))
    assert a == b == c
    assert kb.execute("SELECT host, value FROM object_place").fetchall() == [("win", "C:/Docs/Узел.md")]


def test_two_paths_of_one_file_are_one_place(kb, store, docs, tmp_path):
    version = _version(kb, store, docs)
    linked = tmp_path / "elsewhere" / "узел.md"
    linked.parent.mkdir()
    os.link(docs / MD, linked)                                   # жёсткая ссылка: тот же файл, другой путь
    symlinked = tmp_path / "elsewhere" / "ссылка.md"
    symlinked.symlink_to(docs / MD)
    with kb.transaction():
        for path in (linked, symlinked):
            places.note(kb, version.object_id, 1, path, added_by=PERSON, at=objects._now())
    assert kb.execute("SELECT count(*) FROM object_place").fetchone()[0] == 1


def test_a_file_changed_in_place_moves_its_place_to_the_new_version(kb, store, docs):
    first = _version(kb, store, docs)
    (docs / MD).write_text((docs / MD).read_text(encoding="utf-8") + "\nНовая строка.\n", encoding="utf-8")
    second = _version(kb, store, docs)
    assert (second.object_id, second.n) == (first.object_id, 2)
    assert kb.execute("SELECT object_id, n FROM object_place WHERE gone_at IS NULL").fetchall() == \
        [(first.object_id, 2)]
    assert objects.file_state(kb, store, first.object_id, 1) == "not_found"
    assert objects.file_state(kb, store, first.object_id, 2) == "in_place"


# --- locate смотрит места: размер и время те же — файл не перечитывается ---

def test_locate_finds_a_file_by_its_place_outside_the_documents_folder(kb, store, docs, tmp_path):
    version = _version(kb, store, docs)
    moved = tmp_path / "elsewhere" / "узел.md"
    moved.parent.mkdir()
    shutil.copy2(docs / MD, moved)
    with kb.transaction():
        places.note(kb, version.object_id, 1, moved, added_by=PERSON, at=objects._now())
    (docs / MD).unlink()
    assert objects.locate(kb, store, version.object_id, 1) == moved
    assert objects.file_state(kb, store, version.object_id, 1) == "in_place"


def test_a_place_with_the_same_size_and_time_is_not_read_again(kb, store, docs, monkeypatch):
    version = _version(kb, store, docs)
    monkeypatch.setattr(objects, "_in_docs", lambda *args, **kwargs: None)    # только место, без папки документов
    objects._DIGESTS.clear()                                          # как после перезапуска службы

    def no_reading(*args, **kwargs):
        raise AssertionError("the file was read again")

    monkeypatch.setattr(objects, "_file_digest", no_reading)
    assert objects.locate(kb, store, version.object_id, 1) == (docs / MD).resolve()


def test_a_place_whose_file_changed_is_checked_by_its_digest(kb, store, docs, monkeypatch):
    version = _version(kb, store, docs)
    monkeypatch.setattr(objects, "_in_docs", lambda *args, **kwargs: None)
    file = docs / MD
    st = file.stat()
    os.utime(file, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))    # время другое, байты те же
    objects._DIGESTS.clear()
    assert objects.locate(kb, store, version.object_id, 1) == file.resolve()
    file.write_bytes(file.read_bytes().replace("Кронштейн".encode(), "Консоль!!".encode()))
    objects._DIGESTS.clear()
    assert objects.file_state(kb, store, version.object_id, 1) == "not_found"     # другой файл — не он
