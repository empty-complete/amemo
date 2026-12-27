"""Картинки по адресу (amemo/pictures.py) без базы: служба спрашивает сайт один раз и хранит; внутрь сети, по http и
за страницей под видом картинки не идёт. Сайт — настоящий https на 127.0.0.1 внутри теста: его имя ведёт на общий
адрес, а соединение с этим адресом — к нему (tests/test_remote_bounds.py, tls и trust)."""
import json
import os
import socket
import time
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from amemo import limits, pictures
from test_remote_bounds import _Quiet, _SlowBody

pytest_plugins = ["test_remote_bounds"]                         # фикстуры tls, trust

PNG = b"\x89PNG\r\n\x1a\n" + b"plan"
PUBLIC, DEAD = "93.184.216.34", "93.184.216.35"
SAMPLES = Path(__file__).resolve().parent.parent / "web/src/features/record/pictureSamples.json"


@pytest.fixture
def net(tls, monkeypatch, tmp_path):
    """net(handler) — сайт https://two.test; ответ — его запросы. net.tried — адреса, с которыми соединялись."""
    pictures.configure(tmp_path)
    names = {"two.test": [PUBLIC], "dead.test": [DEAD], "home.test": ["10.0.0.5"], "both.test": [PUBLIC, "10.0.0.5"],
             "localhost": ["127.0.0.1"]}
    real, ports = socket.socket.connect, []

    def getaddrinfo(host, port, *a, **kw):
        if host not in names:
            raise socket.gaierror("no such name")
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in names[host]]

    def connect(sock, address):
        serve.tried.append(address)
        if address != (PUBLIC, 443):
            raise OSError("nobody answers")
        return real(sock, ("127.0.0.1", ports[-1]))

    def serve(handler):
        url, seen = tls(handler)
        ports.append(urlsplit(url).port)
        return seen
    serve.tried = []
    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)
    monkeypatch.setattr(socket.socket, "connect", connect)
    yield serve
    pictures.configure(None)


def _site(pages):
    """pages: путь → байты картинки или страницы; путь → адрес — переадресация; нет пути — 404 с картинкой."""
    class Handler(_Quiet):
        def do_GET(self):
            page = pages.get(self.path)
            body = page if isinstance(page, bytes) else PNG
            self.send_response(302 if isinstance(page, str) else 200 if page else 404)
            if isinstance(page, str):
                self.send_header("Location", page)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except OSError:
                pass
    return Handler


def test_a_site_is_asked_once_and_learns_nothing_but_the_address(net, trust):
    seen = net(_site({"/plan.png?q=%D0%B0": PNG}))
    url = "https://two.test/plan.png?q=%D0%B0"
    assert pictures.load([url], context=trust) == {url}
    assert pictures.load([url, f"{url}#left"], context=trust) == {url, f"{url}#left"}
    assert [r["path"] for r in seen] == ["/plan.png?q=%D0%B0"]
    assert {name.lower() for name in seen[0]["headers"]} == {"host", "accept", "accept-encoding", "user-agent"}
    assert seen[0]["headers"]["User-Agent"].startswith("amemo/")
    path, media = pictures.file_of(pictures.name_of(url))
    assert path.read_bytes() == PNG and media == "image/png"


@pytest.mark.parametrize("url", [
    "https://localhost/a.png", "https://127.0.0.1/a.png", "https://[::1]/a.png", "https://192.168.1.1/a.png",
    "https://home.test/a.png", "https://both.test/a.png", "http://two.test/a.png", "https://two.test:8443/a.png",
    "https://ann:word@two.test/a.png", "https://[x/a.png", "https:///a.png"])
def test_an_address_of_the_own_network_is_never_asked(net, trust, url):
    with pytest.raises(pictures.PictureError):
        pictures.fetch(url, context=trust)
    assert net.tried == []


def test_each_redirect_is_checked_and_three_is_the_most(net, trust):
    seen = net(_site({"/0": "/1", "/1": "/2", "/2": "https://two.test/3", "/3": "/4", "/4": PNG,
                      "/in": "https://127.0.0.1/a.png", "/home": "https://home.test/a.png",
                      "/plain": "http://two.test/4", "/broken": "https://[x"}))
    assert pictures.fetch("https://two.test/1", context=trust) == PNG
    for path in ("/0", "/in", "/home", "/plain", "/broken"):
        with pytest.raises(pictures.PictureError):
            pictures.fetch(f"https://two.test{path}", context=trust)
    assert set(net.tried) == {(PUBLIC, 443)}
    assert [r["path"] for r in seen][-3:] == ["/home", "/plain", "/broken"]        # дальше запроса не было


@pytest.mark.parametrize("page", [
    b"<!doctype html><title>plan.png</title>", b"<svg xmlns='http://www.w3.org/2000/svg'/>",
    PNG + bytes(11 << 20), None], ids=["html", "svg", "11 MB", "404"])
def test_what_is_not_a_picture_or_too_large_is_not_kept(net, trust, page):
    net(_site({"/plan.png": page} if page else {}))
    assert pictures.load(["https://two.test/plan.png"], context=trust) == set()
    assert not pictures.kept("https://two.test/plan.png")


def test_a_site_that_is_silent_is_waited_for_once(net, trust, monkeypatch):
    monkeypatch.setattr(limits, "PICTURES_THREADS", 1)
    net(_site({"/a.png": PNG}))
    dead = [f"https://dead.test/{n}.png" for n in range(5)]
    assert pictures.load([*dead, "https://two.test/a.png"], context=trust) == {"https://two.test/a.png"}
    assert net.tried == [(DEAD, 443), (PUBLIC, 443)]


@pytest.mark.serial(reason="measures time")
def test_a_slow_picture_ends_at_the_deadline(net, trust, monkeypatch):
    monkeypatch.setattr(limits, "PICTURE_DEADLINE", 1.0)
    net(_SlowBody)
    started = time.monotonic()
    with pytest.raises(pictures.PictureError) as e:
        pictures.fetch("https://two.test/a.png", context=trust)
    assert time.monotonic() - started < 5 and e.value.silent


def test_the_longest_unread_go_first(tmp_path, monkeypatch):
    pictures.configure(tmp_path)
    monkeypatch.setattr(limits, "PICTURES_KEPT", 3 * len(PNG))
    urls = [f"https://two.test/{n}.png" for n in range(4)]
    for n, url in enumerate(urls[:3], 1):
        pictures._save(url, PNG)
        os.utime(pictures.file_of(pictures.name_of(url))[0], (n, n))
    assert pictures.kept(urls[0])                                # прочитана сейчас
    pictures._save(urls[3], PNG)
    assert [bool(pictures.kept(url)) for url in urls] == [True, False, True, True]
    pictures.configure(None)


@pytest.mark.parametrize("sample", json.loads(SAMPLES.read_text(encoding="utf-8")))
def test_an_address_is_found_as_the_page_writes_it(sample):
    """Те же образцы читает страница (markdown.test.ts): иначе своя картинка ждала бы нажатия."""
    assert set(sample["urls"]) <= pictures.addresses(sample["text"])
