"""«Ещё стили» (литература 8.7, lit-25; П8.26) на записанных ответах: поиск не делает запросов; «Скачать» — один
запрос на файл, только raw.githubusercontent.com хранилища CSL, без переходов. Без базы."""
import io
import urllib.error
from pathlib import Path

import pytest

from amemo.cite import style_fetch

HERE = Path(__file__).parent / "fixtures" / "csl"


class Answer(io.BytesIO):
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


@pytest.fixture
def opened(monkeypatch):
    urls: list[str] = []
    files = {"dependent/nature-biotechnology.csl": HERE / "nature-biotechnology.csl", "nature.csl": HERE / "nature.csl"}

    def fake(url):
        urls.append(url)
        name = url.removeprefix(style_fetch.HOST + "/")
        if name not in files:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        return Answer(files[name].read_bytes())
    monkeypatch.setattr(style_fetch, "_open", fake)
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **k: pytest.fail("a request outside _open"))
    return urls


def test_p8_26_search_makes_no_request(opened):
    found = style_fetch.find("nature biotech")
    assert found[0]["id"] == "nature-biotechnology" and found[0]["parent"] == "nature"
    assert style_fetch.find("no such journal at all xyzzy") == [] and opened == []


def test_p8_26_download_is_one_request_a_file_to_the_csl_repository(opened):
    data = style_fetch.fetch("nature-biotechnology")
    assert b"independent-parent" in data
    assert opened == ["https://raw.githubusercontent.com/citation-style-language/styles/master/"
                      "dependent/nature-biotechnology.csl"]
    style_fetch.fetch("nature")
    assert opened[-1].endswith("/master/nature.csl") and len(opened) == 2


def test_p8_26_a_missing_file_is_nothing_found_and_no_redirect_is_followed(opened, monkeypatch):
    with pytest.raises(style_fetch.FetchError) as e:
        style_fetch.fetch("ieee")
    assert e.value.code == "style_not_found"
    handler = style_fetch._NoRedirect()
    assert handler.redirect_request(None, None, 302, "Found", {}, "https://example.org/") is None
    with pytest.raises(style_fetch.FetchError) as unknown:
        style_fetch.fetch("not-in-the-index")
    assert unknown.value.code == "style_not_found" and len(opened) == 1


def test_styles_4_an_exact_name_comes_first_among_many_matches():
    # «Science» matches 828 styles; it used to be cut at the first 50 in the order of ids
    for name in ("Science", "Medicine", "gene", "RNA"):
        got = style_fetch.find(name)
        assert got and got[0]["id"] == name.lower(), (name, [r["id"] for r in got[:3]])
