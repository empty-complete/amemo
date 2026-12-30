"""Клиент местного API Zotero против поддельного Zotero (план литературы, lit-33; спецификация, разделы 9.1–9.4):
П9.1 (то, что делает клиент), П9.3, П9.13, П9.27. Настоящий Zotero не нужен."""
import hashlib
import http.client
import http.server
import itertools
import threading
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

import pytest

import fake_zotero
from amemo import __version__
from amemo.zotero import client
from amemo.zotero.client import ZoteroError


@pytest.fixture
def zotero(tmp_path):
    with fake_zotero.serve(tmp_path) as fake:
        yield fake


class _Recorder(http.server.BaseHTTPRequestHandler):
    """Чужой сервер (прокси или адрес переадресации): записывает всё, что к нему пришло."""
    seen: list

    def log_message(self, *a):
        pass

    def _any(self):
        self.seen.append((self.command, self.path))
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    do_GET = do_POST = do_CONNECT = _any


@pytest.fixture
def recorder():
    handler = type("Recorder", (_Recorder,), {"seen": []})
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield handler.seen, f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    server.server_close()


# --- П9.1: подключение


def test_p9_1_ready(zotero):
    state = client.state(base=zotero.base)
    assert state == client.State("ready", zotero.server_id, "10.0.11", "44")


def test_p9_1_closed(zotero):
    zotero.close()
    assert client.state(base=zotero.base).kind == "closed"


def test_p9_1_connection_dropped_without_answer_is_not_closed(zotero):
    zotero.drop = True
    assert client.state(base=zotero.base).kind == "silent"
    with pytest.raises(ZoteroError) as e:
        list(client.pages(base=zotero.base))
    assert e.value.kind == "silent"


def test_p9_1_forbidden(zotero):
    zotero.status = 403
    assert client.state(base=zotero.base).kind == "forbidden"


def test_p9_1_no_version_header(zotero):
    zotero.no_version = True
    assert client.state(base=zotero.base).kind == "version"
    with pytest.raises(ZoteroError) as e:
        client.file_url("P2Q3R4S5", base=zotero.base)
    assert e.value.kind == "version"


def test_p9_1_reads_in_pages_of_100(tmp_path):
    with fake_zotero.serve(tmp_path, fake_zotero.big_library(250)) as fake:
        got = list(client.pages(base=fake.base))
        lists = [r for r in fake.seen("GET", "/api/users/0/items")]
    assert [p.start for p in got] == [0, 100, 200]
    assert [len(p.items) for p in got] == [100, 100, 50]
    keys = [i["key"] for p in got for i in p.items]
    assert len(keys) == len(set(keys)) == got[0].total == 250
    assert {p.library_version for p in got} == {got[0].library_version}
    assert all(r.query["limit"] == ["100"] for r in lists)


def test_p9_1_a_page_longer_than_the_limit_is_not_an_error(zotero, monkeypatch):
    """Местный Zotero предела limit не держит: длинная страница читается дальше, а не бросается."""
    calls = []

    def answer(path, params=None, **kw):
        calls.append(params["start"])
        body = b"[" + b",".join(b'{"key":"K%dAAAAAA"}' % n for n in range(3 if params["start"] == 0 else 1)) + b"]"
        message = http.client.HTTPMessage()
        message["Total-Results"] = "4"
        return client._Answer(200, message, body)

    monkeypatch.setattr(client, "_get", answer)
    got = list(client.pages(limit=2, base=zotero.base))
    assert calls == [0, 3] and sum(len(p.items) for p in got) == 4


def test_p9_1_file_place_from_view_url(zotero):
    url = client.file_url("P2Q3R4S5", base=zotero.base)
    assert url.startswith("file:///") and "%20" in url
    path = Path(urllib.request.url2pathname(urlsplit(url).path))
    assert path == zotero.file_path("P2Q3R4S5") and path.exists()
    assert hashlib.md5(path.read_bytes()).hexdigest() == zotero.items()["P2Q3R4S5"]["data"]["md5"]
    assert [r.path for r in zotero.seen()] == ["/api/users/0/items/P2Q3R4S5/file/view/url"]


def test_p9_1_attachment_without_parent(zotero):
    top = [i for p in client.pages("items/top", base=zotero.base) for i in p.items]
    lone = next(i for i in top if i["key"] == "W2X3Y4Z5")
    assert lone["data"]["itemType"] == "attachment" and "parentItem" not in lone["data"]
    assert client.file_url("W2X3Y4Z5", base=zotero.base).endswith("/scan-07.pdf")
    assert client.fulltext("W2X3Y4Z5", base=zotero.base) is None       # новый файл: текста ещё нет


def test_p9_1_no_file_is_none(zotero):
    assert client.file_url("A2B3C4D5", base=zotero.base) is None


def test_p9_1_children_and_fulltext(zotero):
    kids = client.children("A2B3C4D5", base=zotero.base)
    assert sorted(k["key"] for k in kids) == ["N2N3N4N5", "P2Q3R4S5"]
    full = client.fulltext("P2Q3R4S5", base=zotero.base)
    assert full.indexed_pages == full.total_pages == 3 and full.content.count("\f") == 2
    part = client.fulltext("K2L3M4N5", base=zotero.base)
    assert part.indexed_pages == 3 < part.total_pages == 5
    epub = client.fulltext("E2F3G4H5", base=zotero.base)
    assert epub.total_pages is None and epub.indexed_chars == epub.total_chars == len(epub.content)


def test_p9_1_changed_and_removed_items(zotero):
    first = client.versions(base=zotero.base)
    assert "T2T3T4T5" not in first.keys and first.total == len(first.keys)     # в корзине — не в списке
    zotero.change("B2C3D4E5", title="Stone and Glass: A Field Guide, revised")
    zotero.remove("R2S3T4U5")
    since = client.versions(since=first.library_version, base=zotero.base)
    assert since.keys == {"B2C3D4E5": first.library_version + 1}
    full = client.versions(base=zotero.base)
    assert "R2S3T4U5" not in full.keys and full.library_version == first.library_version + 2
    trash = [i["key"] for p in client.pages("items/trash", base=zotero.base) for i in p.items]
    assert trash == ["T2T3T4T5"]


def test_groups_by_number_and_name_in_both_shapes(zotero, monkeypatch):
    assert client.groups(base=zotero.base) == []
    zotero.add_group(42, "Лаборатория")
    assert client.groups(base=zotero.base) == [{"id": 42, "name": "Лаборатория"}]
    rows = [{"id": 7, "data": {"id": 7, "name": "Фасады"}}, {"data": {"id": 8, "name": "Стекло"}},
            {"id": "9", "name": "Узлы"}, {"id": 10}, {"name": "без номера"}, {"id": "x"}, "мусор"]
    # an answer that does not know start repeats itself: the list still ends
    monkeypatch.setattr(client, "pages", lambda *a, **kw: itertools.repeat(client.Page(rows, 0, None, None, None)))
    assert client.groups() == [{"id": 7, "name": "Фасады"}, {"id": 8, "name": "Стекло"}, {"id": 9, "name": "Узлы"},
                               {"id": 10, "name": "10"}]


def test_p9_1_deleted_answers_404(zotero):
    with pytest.raises(ZoteroError) as e:
        client.versions("deleted", since=0, base=zotero.base)
    assert e.value.kind == "missing" and e.value.status == 404


def test_p9_1_another_server_id(zotero):
    before = client.state(base=zotero.base).server_id
    zotero.new_server_id()
    with pytest.raises(ZoteroError) as e:
        list(client.pages(base=zotero.base, server_id=before))
    assert e.value.kind == "other_zotero" and e.value.server_id == zotero.server_id != before
    assert client.state(base=zotero.base).server_id == zotero.server_id


def test_p9_1_412_carries_the_server_id(zotero):
    zotero.status = 412
    with pytest.raises(ZoteroError) as e:
        client.versions(base=zotero.base)
    assert (e.value.kind, e.value.status, e.value.server_id) == ("changed", 412, zotero.server_id)


def test_formatted_lists_are_refused_before_any_request(zotero):
    for params in ({"format": "bib"}, {"style": "gost-r-7-0-5-2008-numeric"}, {"format": "citation"}):
        with pytest.raises(ValueError):
            list(client.pages(params=params, base=zotero.base))
    assert zotero.requests == []


def test_only_the_local_http_api(zotero):
    for base in ("https://localhost:23119/api/", "file:///tmp/api/", "http://localhost:23119/"):
        with pytest.raises(ValueError):
            client.state(base=base)
    # not localhost: on Windows it means ::1 first, where Zotero does not listen, and every request waits for a refusal
    assert client.ZOTERO_URL == "http://127.0.0.1:23119/api/"


def test_bytes_go_only_to_this_zotero_whatever_name_it_gives_itself():
    for named in ("http://localhost:23119/upload/1?k=2", "http://127.0.0.1:23119/upload/1?k=2"):
        assert client._local_upload(named, client.ZOTERO_URL) == "http://127.0.0.1:23119/upload/1?k=2"
    for named in ("http://localhost:23120/u", "https://localhost:23119/u", "http://example.org:23119/u",
                  "http://localhost:23119@example.org/u"):
        with pytest.raises(ZoteroError):
            client._local_upload(named, client.ZOTERO_URL)


# --- П9.3, П9.13: заголовки


def test_p9_3_host_header(zotero):
    client.state(base=zotero.base)
    list(client.pages(base=zotero.base))
    client.fulltext("P2Q3R4S5", base=zotero.base)
    assert zotero.requests and {r.headers["host"] for r in zotero.requests} == {"localhost:23119"}
    # сама подделка, как Zotero 10, отвечает на чужой Host отказом
    conn = http.client.HTTPConnection("127.0.0.1", urlsplit(zotero.base).port, timeout=5)
    conn.request("GET", "/api/", headers={"Host": f"127.0.0.1:{urlsplit(zotero.base).port}"})
    assert conn.getresponse().status == 400


def test_p9_13_user_agent_without_origin(zotero):
    client.state(base=zotero.base)
    list(client.pages(base=zotero.base))
    client.file_url("P2Q3R4S5", base=zotero.base)
    assert zotero.requests
    for r in zotero.requests:
        assert r.headers["user-agent"] == f"amemo/{__version__}"
        assert "origin" not in r.headers and "zotero-allowed-request" not in r.headers


# --- П9.27: без прокси и без переадресаций


def test_p9_27_http_proxy_is_not_used(zotero, recorder, monkeypatch):
    seen, proxy = recorder
    for name in ("NO_PROXY", "no_proxy"):
        monkeypatch.delenv(name, raising=False)
    for name in ("HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.setenv(name, proxy)
    assert urllib.request.getproxies().get("http") == proxy        # обычный открыватель пошёл бы через прокси
    assert client.state(base=zotero.base).kind == "ready"
    assert client.versions(base=zotero.base).keys
    assert seen == [] and len(zotero.requests) == 2


def test_p9_27_redirect_is_not_followed(zotero, recorder):
    seen, elsewhere = recorder
    zotero.redirect_to = f"{elsewhere}/api/"
    assert client.state(base=zotero.base).kind == "redirect"
    with pytest.raises(ZoteroError) as e:
        list(client.pages(base=zotero.base))
    assert e.value.kind == "redirect"
    assert seen == []
