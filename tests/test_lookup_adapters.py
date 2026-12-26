"""«В сети»: адаптеры против записанных ответов (литература, lit-28): П5.23, П5.24, П5.25 и темп (измерение 8).
Сети нет: get — словарь записанных ответов (tests/fixtures/lookup, README называет записанные и сделанные руками)."""
import json
import urllib.request
from pathlib import Path

import pytest

from amemo import __version__
from amemo.cite import lookup
from amemo.cite.lookup import Offline, changes, look, plan, route

FIX = Path(__file__).parent / "fixtures" / "lookup"
FIRST_PAGE = "Deep learning\nYann LeCun, Yoshua Bengio & Geoffrey Hinton\nDeep learning allows computational models"


class Net:
    """Записанные ответы: по началу адреса — (статус, файл или b"") или исключение; запросы запоминаются."""

    def __init__(self, answers):
        self.answers, self.calls = answers, []

    def __call__(self, url, headers):
        self.calls.append((url, headers))
        for start, answer in self.answers.items():
            if url.startswith(start):
                if isinstance(answer, Exception):
                    raise answer
                status, name = answer
                return status, (FIX / name).read_bytes() if name else b""
        raise AssertionError(f"unexpected request {url}")


class Still:
    def wait(self, to):
        pass


DOI = "https://doi.org/"
ARXIV = "https://export.arxiv.org/api/query"
OL = "https://openlibrary.org/api/books"
CR = "https://api.crossref.org/works?"


@pytest.mark.parametrize("bib, start, ok, empty", [
    ({"DOI": "10.1038/nature14539"}, DOI, "doi_200.json", None),
    ({"arxiv": "1706.03762"}, ARXIV, "arxiv_200.xml", "arxiv_none.xml"),
    ({"ISBN": "978-0-262-03561-3"}, OL, "openlibrary_200.json", "openlibrary_none.json"),
    ({"title": "Deep learning"}, CR, "crossref_search.json", None),
])
def test_p5_23_every_adapter_against_recorded_answers(bib, start, ok, empty):
    def one(answer):
        net = Net({start: answer})
        got = look(bib, first_page=FIRST_PAGE, pages=9, get=net, pacer=Still())
        assert len(net.calls) == 1 and net.calls[0][0].startswith(start)
        assert not any("mailto" in u or "@" in u or any("@" in v for v in h.values()) for u, h in net.calls)
        return got
    found = one((200, ok))
    assert found["state"] == "found" and found["candidates"][0]["csl"]["title"]
    for status in (204, 404, 406):
        assert one((status, None))["state"] == "nothing"
    if empty:
        assert one((200, empty))["state"] == "nothing"
    assert one((429, None))["state"] == "busy"
    assert one(Offline("timed out"))["state"] == "offline"


def test_p5_23_the_request_names_amemo_and_its_version_and_carries_no_mail(monkeypatch):
    seen = []

    def urlopen(request, timeout):
        seen.append(request)
        raise TimeoutError("timed out")
    monkeypatch.setattr(lookup.OPENER, "open", urlopen)
    with pytest.raises(Offline):
        lookup.http_get(lookup.doi.url("10.1038/nature14539"), {"Accept": lookup.doi.ACCEPT})
    [request] = seen
    assert request.get_header("User-agent") == f"amemo/{__version__}"
    assert "@" not in request.full_url and not any("@" in v for _, v in request.header_items())


def test_a_trickling_answer_ends_at_one_deadline_and_a_redirect_is_https_only_with_its_body_unread(monkeypatch):
    # text-lookup-6: timeout limited one socket read, so a server sending a byte every 10 s held the only runner of
    # jobs for days; the redirect handler read an endless body into memory and followed http and ftp
    class Trickle:
        status, headers = 200, {}

        def read1(self, amount):
            return b"x"

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    clock = iter(range(0, 1000, 10))
    monkeypatch.setattr(lookup.OPENER, "open", lambda request, timeout: Trickle())
    monkeypatch.setattr(lookup.time, "monotonic", lambda: next(clock))
    with pytest.raises(Offline):
        lookup.http_get("https://doi.org/10.1/x", {})
    monkeypatch.undo()

    class Endless:
        def read(self, *args):
            raise AssertionError("the body of a redirect is read")

        def close(self):
            pass

    handler = lookup._Redirect()
    handler.parent = type("Parent", (), {"open": lambda self, request, timeout=None: request.full_url})()
    request = urllib.request.Request("https://doi.org/10.1/x")
    request.timeout = 1
    assert handler.http_error_302(request, Endless(), 302, "Found", {"location": "https://a.example/w"}) \
        == "https://a.example/w"
    with pytest.raises(Offline):
        handler.http_error_302(request, Endless(), 302, "Found", {"location": "http://a.example/w"})


def test_p5_23_a_doi_without_an_answer_does_not_become_a_title_search():
    net = Net({DOI: (404, None)})
    got = look({"DOI": "10.1038/nature14539", "title": "Deep learning"}, first_page=None, pages=None, get=net,
               pacer=Still())
    assert got["state"] == "nothing" and got["to"] == "doi" and len(net.calls) == 1


def test_one_sure_match_with_the_first_page_and_the_retraction_from_the_registry():
    got = look({"DOI": "10.1038/nature14539"}, first_page=FIRST_PAGE, pages=9, get=Net({DOI: (200, "doi_200.json")}),
               pacer=Still())
    [hit] = got["candidates"]
    assert hit["sure"] and hit["csl"]["type"] == "article-journal" and hit["csl"]["DOI"] == "10.1038/nature14539"
    assert "abstract" not in hit["csl"] and hit["line"].startswith("LeCun Y., Bengio Y., Hinton G. Deep learning. Nature. 2015")
    bad = look({"DOI": "10.1016/S0140-6736(97)11096-0"}, first_page=None, pages=None,
               get=Net({DOI: (200, "doi_retracted.json")}), pacer=Still())
    assert bad["candidates"][0]["retracted"] == "10.1016/s0140-6736(10)60175-4"
    assert changes({}, bad["candidates"][0], None)[0]["status"] == "retracted"


def test_p5_24_a_russian_card_and_a_latin_answer_fill_bib_en_and_leave_bib():
    got = look({"DOI": "10.1038/nature14539"}, first_page=None, pages=None, get=Net({DOI: (200, "doi_200.json")}),
               pacer=Still())
    bib = {"title": "Глубокое обучение", "language": "ru", "DOI": "10.1038/nature14539"}
    patch, en = changes(bib, got["candidates"][0], None)
    assert patch == {} and en["title"] == "Deep learning" and en["container-title"] == "Nature"


def test_p5_25_a_scan_without_a_title_shows_candidates_and_chooses_none():
    got = look({"title": "Deep learning LeCun"}, first_page=None, pages=None,
               get=Net({CR: (200, "crossref_search.json")}), pacer=Still())
    assert len(got["candidates"]) == 3 and not any(c["sure"] for c in got["candidates"])


def test_a_book_answer_for_a_short_file_is_the_container_of_a_chapter():
    net = Net({DOI: (200, "doi_200.json")})
    one = look({"DOI": "10.1/x"}, first_page=None, pages=12, get=net, pacer=Still())["candidates"][0]
    one = {**one, "csl": {**one["csl"], "type": "book"}, "as": "container"}
    patch, _ = changes({"type": "document", "title": "Chapter one"}, one, 12)
    assert patch["container-title"] == "Deep learning" and patch["type"] == "chapter" and "DOI" not in patch


def test_an_answer_with_nul_or_a_lone_surrogate_is_stored_without_them():
    # jsonb refuses both: kept, they failed the job's cursor and the same request went out again every second
    raw = {"type": "journal-article", "title": ["Deep\x00 learning\ud800"], "DOI": "10.1038/nature\x0014539",
           "author": [{"family": "LeCun\x00", "given": "Yann\udfff"}], "publisher": "\x00"}
    got = lookup.clean(raw)
    assert got == {"type": "article-journal", "title": "Deep learning", "DOI": "10.1038/nature14539",
                   "author": [{"family": "LeCun", "given": "Yann"}]}
    assert lookup.line(got).encode("utf-8")


def test_a_short_book_answering_with_its_own_title_is_the_card_itself_and_a_container_is_never_sure():
    # text-lookup-0: a 48-page book with a DOI became a chapter inside itself, its author named as its editor
    book = json.dumps({"type": "book", "title": "Glass facades", "author": [{"family": "Ivanov", "given": "I."}],
                       "publisher": "ACME", "issued": {"date-parts": [[2020]]}, "DOI": "10.1/glass"}).encode()
    net = lambda url, headers: (200, book)  # noqa: E731
    page = "Glass facades\nI. Ivanov\nACME 2020"
    card = {"type": "document", "title": "Glass facades", "DOI": "10.1/glass"}
    [own] = look(card, first_page=page, pages=48, get=net, pacer=Still())["candidates"]
    assert "as" not in own and own["sure"]
    patch, _ = changes(card, own, 48)
    assert patch["title"] == "Glass facades" and "container-title" not in patch and "editor" not in patch
    chapter = {"type": "document", "title": "Sealing of joints", "DOI": "10.1/glass"}
    [box] = look(chapter, first_page=page, pages=12, get=net, pacer=Still())["candidates"]
    assert box["as"] == "container" and not box["sure"]


def test_route_and_plan_name_one_recipient_per_card_and_skip_empty_recipients():
    assert route({"DOI": "https://doi.org/10.1/X", "ISBN": "9780262035613"}) == ("doi", "10.1/x")
    assert route({"number": "arXiv:1706.03762v7"}) == ("arxiv", "1706.03762")
    assert route({"type": "document"}) is None
    bibs = [{"DOI": f"10.1/{i}"} for i in range(40)] + [{"ISBN": "9780262035613"}] * 5 + [{"title": "Нагрузки"}] * 7
    assert plan(bibs + [{}]) == [{"to": "doi", "count": 40}, {"to": "isbn", "count": 5}, {"to": "title", "count": 7}]


def test_measure_8_the_pacer_keeps_three_requests_a_second_and_one_in_three_seconds_for_arxiv():
    now = [0.0]
    pacer = lookup.Pacer(sleep=lambda s: now.__setitem__(0, now[0] + s), clock=lambda: now[0])
    stamps = []
    for _ in range(40):
        pacer.wait("doi")
        stamps.append(now[0])
    assert all(b - a >= 1 / 3 - 1e-9 for a, b in zip(stamps, stamps[1:]))
    pacer.wait("arxiv")
    first = now[0]
    pacer.wait("arxiv")
    assert now[0] - first >= 3.0
