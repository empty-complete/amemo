"""Вид места раздела 6.4 таблицей (lit-3): формы пути со всех сторон, путь, который открывает процесс, имя
дистрибутива WSL, разложенное имя на диске. Базы не нужно: файл идёт и в задании Windows (ci.yml). Тесты идут только
в CI."""
import os
import subprocess
import unicodedata
from pathlib import Path

import pytest

from amemo import places, portable


# --- раздел 6.4: формы места таблицей ---

FORMS = [
    # (путь, сторона, дистрибутив) → (host, value, key)
    (r"C:\Docs\A.pdf", "win", None, ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),
    ("c:/Docs/A.pdf", "win", None, ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),
    (r"C:\Docs\..\Docs\.\A.pdf", "win", None, ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),
    ("/mnt/c/Docs/A.pdf", "wsl", "Ubuntu", ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),
    (r"C:\Docs\A.pdf", "wsl", "Ubuntu", ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),   # a list made on Windows
    (r"\\srv\share\A.pdf", "win", None, ("win", "//srv/share/A.pdf", "//srv/share/a.pdf")),
    ("/home/me/a.pdf", "wsl", "Ubuntu", ("wsl", "Ubuntu:/home/me/a.pdf", "Ubuntu:/home/me/a.pdf")),
    (r"\\wsl.localhost\Ubuntu\home\me\a.pdf", "win", None, ("wsl", "Ubuntu:/home/me/a.pdf", "Ubuntu:/home/me/a.pdf")),
    (r"\\wsl$\Ubuntu\home\me\a.pdf", "win", None, ("wsl", "Ubuntu:/home/me/a.pdf", "Ubuntu:/home/me/a.pdf")),
    ("/home/me/A.pdf", "posix", None, ("posix", "/home/me/A.pdf", "/home/me/A.pdf")),
    ("/home/me/./x/../A.pdf", "posix", None, ("posix", "/home/me/A.pdf", "/home/me/A.pdf")),
    # NFC: «й» из двух знаков (macOS, архивы) — тот же вид, что из одного
    ("C:/Docs/\u0438\u0306.pdf", "win", None, ("win", "C:/Docs/\u0439.pdf", "c:/docs/\u0439.pdf")),
    # приставка длинного пути (portable.long_path: корень документов службы на Windows) — не часть места
    (r"\\?\C:\Docs\A.pdf", "win", None, ("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")),
    (r"\\?\UNC\srv\share\A.pdf", "win", None, ("win", "//srv/share/A.pdf", "//srv/share/a.pdf")),
    (r"\\?\UNC\wsl.localhost\Ubuntu\home\me\a.pdf", "win", None,
     ("wsl", "Ubuntu:/home/me/a.pdf", "Ubuntu:/home/me/a.pdf")),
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
    if (host, side) == ("win", "win"):          # на Windows — длинный путь: файлы глубже 260 знаков открываются
        expected = os.fspath(portable.long_path(Path(expected)))
    assert places.path_of(host, value, side=side, distro="Ubuntu") == expected


# --- имя дистрибутива WSL не выдумывается ---

class _Run:
    def __init__(self, out=None):
        self.out, self.calls = out, 0

    def __call__(self, *args, **kwargs):
        self.calls += 1
        if self.out is None:
            raise FileNotFoundError("wslpath")
        return subprocess.CompletedProcess(args, 0, stdout=self.out, stderr="")


def test_without_the_variable_the_name_is_asked_from_the_system_once(monkeypatch):
    monkeypatch.delenv("WSL_DISTRO_NAME", raising=False)
    monkeypatch.setattr(places, "_ASKED", [])
    run = _Run("\\\\wsl.localhost\\Ubuntu\\\n")
    monkeypatch.setattr(places.subprocess, "run", run)
    assert places.this_distro() == places.this_distro() == "Ubuntu"
    assert run.calls == 1                                       # один раз на процесс
    assert places.form("/home/me/a.pdf", side="wsl") == places.Form("wsl", "Ubuntu:/home/me/a.pdf",
                                                                     "Ubuntu:/home/me/a.pdf")


def test_an_unknown_name_gives_no_wsl_place(monkeypatch):
    monkeypatch.delenv("WSL_DISTRO_NAME", raising=False)
    monkeypatch.setattr(places, "_ASKED", [])
    monkeypatch.setattr(places.subprocess, "run", _Run())
    assert places.this_distro() is None
    with pytest.raises(places.NoDistro):
        places.form("/home/me/a.pdf", side="wsl")
    for value in ("WSL:/home/me/a.pdf", "Ubuntu:/home/me/a.pdf"):
        assert places.path_of("wsl", value, side="wsl") is None
    # диск Windows имени не требует
    assert places.form("/mnt/c/Docs/A.pdf", side="wsl") == places.Form("win", "C:/Docs/A.pdf", "c:/docs/a.pdf")


# --- разложенное имя на диске: место в NFC открывает файл ---

def test_a_decomposed_name_on_disk_is_reached_by_its_nfc_place(tmp_path):
    name = unicodedata.normalize("NFD", "Отчёт й")
    folder = tmp_path / name
    folder.mkdir()
    file = folder / f"{name}.md"
    file.write_text("текст", encoding="utf-8")
    st = file.stat()
    value = unicodedata.normalize("NFC", str(file))
    if os.path.exists(value):
        pytest.skip("this file system compares names in NFC")
    place = places.Place(None, None, 1, "posix", value, st.st_size, st.st_mtime_ns, "sha256:" + "0" * 64)
    found = places.reach(place, side="posix")
    assert found is not None and found.samefile(file)


def test_a_decomposed_file_name_chosen_by_the_person_is_allowed_by_its_nfc_path(tmp_path):
    name = unicodedata.normalize("NFD", "Отчёт й")
    file = tmp_path / f"{name}.pdf"
    file.write_bytes(b"%PDF-1.4")
    value = unicodedata.normalize("NFC", str(file))
    if os.path.exists(value):
        pytest.skip("this file system compares names in NFC")
    assert places.allowed(value).samefile(file)


def test_a_text_or_a_picture_is_taken_when_chosen_in_the_dialog_and_refused_when_pasted(tmp_path):
    note = tmp_path / "notes.md"
    note.write_text("# Заметка", encoding="utf-8")
    assert places.allowed(str(note), chosen=True).samefile(note)
    with pytest.raises(places.PathRefused) as refused:
        places.allowed(str(note))
    assert refused.value.code == "path_not_document"
