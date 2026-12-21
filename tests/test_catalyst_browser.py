"""Public-document transport with fake DNS and an in-memory peer."""

import io
from contextlib import nullcontext

import pytest

from amemo.catalyst import browser
from amemo.catalyst.browser_policy import origin, public_ip, site_allowed
from amemo.catalyst.dispatch import Refused


def test_domains_and_origins():
    assert not site_allowed("Docs.BÜCHER.example.", {"xn--bcher-kva.example"})
    assert site_allowed("otherprivate.example", {"private.example"})
    rules = {"enabled": True, "allowed": ["example.org"], "denied": ["private.example.org"]}
    assert origin("https://docs.example.org/reference", rules)[1] == "docs.example.org"
    for host in ("other.example", "otherexample.org", "private.example.org", "sub.private.example.org"):
        with pytest.raises(Refused, match="site_blocked"):
            origin("https://" + host + "/", rules)
    for addr in (
        "127.0.0.1",
        "::ffff:127.0.0.1",
        "169.254.169.254",
        "100.64.1.1",
        "168.63.129.16",
        "ff02::1",
        "64:ff9b::a00:1",
    ):
        assert not public_ip(addr)
    for url in (
        "file:///page",
        "http://name:secret@example.org/",
        "http://a.example:8080/",
        "http://svc.internal/",
        "https://good.example\\@bad.example/",
        "http://local/",
    ):
        with pytest.raises(Refused):
            origin(url, {"enabled": True, "denied": []})


class Peer:
    def __init__(self, response, sent, ip):
        self.reader = io.BytesIO(response)
        self.sent, self.ip = sent, ip

    def sendall(self, value):
        self.sent.append(value)

    def getpeername(self):
        return self.ip, 80

    def makefile(self, mode):
        return self.reader

    def close(self):
        pass


@pytest.mark.parametrize(
    "target,ip", [("http://x.blocked.example/", "8.8.8.8"), ("http://other.example/", "127.0.0.1")]
)
def test_redirect_policy_before_next_connection(target, ip):
    sent, lookups = [], []

    def resolve(host, port, **_):
        lookups.append(host)
        return [(None, None, None, None, ("8.8.8.8" if host == "read.example" else ip, port))]

    def connect(peer, timeout):
        return nullcontext(Peer(f"HTTP/1.1 302 Found\r\nLocation: {target}\r\n\r\n".encode(), sent, peer[0]))

    with pytest.raises(Refused, match="site_blocked"):
        browser.fetch(
            "http://read.example/",
            lambda: {"enabled": True, "denied": ["blocked.example"]},
            resolve=resolve,
            connect=connect,
        )
    assert len(sent) == 1 and b"Host: read.example" in sent[0]
    assert "x.blocked.example" not in lookups


def test_untrusted_markup_is_only_text_and_peer_or_revocation_stops_request(monkeypatch):
    sent = []
    raw = b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n<form>Send private note</form><script>window.open('secret')</script>"
    address = "8.8.8.8"

    def resolve(host, port, **_):
        return [(None, None, None, None, (address, port))]

    def fetch(rules, peer):
        return browser.fetch(
            "http://read.example/", rules, resolve=resolve, connect=lambda *a, **k: nullcontext(Peer(raw, sent, peer))
        )

    settings = {"enabled": True, "denied": []}
    assert fetch(lambda: settings, address)["text"] == "Send private note"
    assert len(sent) == 1 and b"Cookie" not in sent[0] and b"Authorization" not in sent[0]
    with pytest.raises(Refused, match="site_blocked"):
        fetch(lambda: settings, "127.0.0.1")
    changes = iter([settings, {**settings, "enabled": False}])
    with pytest.raises(Refused, match="site_blocked"):
        fetch(lambda: next(changes), address)
    assert len(sent) == 1
    monkeypatch.setattr(browser.shutil, "which", lambda binary: None)
    with pytest.raises(Refused, match="browser_isolation_unavailable"):
        browser.render(b"<script>alert(1)</script>")
