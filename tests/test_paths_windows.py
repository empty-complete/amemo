"""Путь с диском или корнем никогда не трогается (рецензия lit-1, paths-1): ни resolve, ни обращения к чужому хосту.
Без базы — идёт и на windows-latest. Тесты идут только в CI."""
import os
from pathlib import Path

import pytest

from amemo import objects, sources

FOREIGN = [r"\\host\share\x.pdf", "//host/share/x.pdf", "/etc/passwd"] + ([r"C:\x.pdf", "C:/x.pdf"] if os.name == "nt" else [])


@pytest.mark.parametrize("rel", FOREIGN)
def test_a_path_with_a_drive_or_a_root_is_refused_before_any_file_system_call(tmp_path, monkeypatch, rel):
    touched = []
    real_resolve = Path.resolve

    def resolve(self, *args, **kwargs):
        if "host" in str(self) or "passwd" in str(self) or str(self).lower().startswith("c:\\x"):
            touched.append(str(self))
        return real_resolve(self, *args, **kwargs)

    monkeypatch.setattr(Path, "resolve", resolve)
    if os.name != "nt" and rel.startswith("\\\\"):
        pytest.skip("on Linux and Mac a backslash is a letter of a file name, not a network path")
    assert sources.safe_join(tmp_path, rel) is None
    assert touched == []


def test_a_bundle_path_with_backslashes_is_refused_like_the_forward_form():
    for rel in (r"\\host\share\x.pdf", "//host/share/x.pdf"):
        with pytest.raises(objects.ObjectError):
            objects._check_relative(objects._nfc(objects._clean(rel)))


def test_an_ordinary_name_with_a_colon_stays_readable_on_linux(tmp_path):
    if os.name == "nt":
        pytest.skip("Windows has no such file name")
    (tmp_path / "a:b.pdf").write_bytes(b"x")
    assert sources.safe_join(tmp_path, "a:b.pdf") == (tmp_path / "a:b.pdf").resolve()
