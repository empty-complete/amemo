"""Read-only, bounded text previews. No ambient cookies, proxies, service tokens or browser profile."""

import http.client
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from contextlib import closing, contextmanager
from threading import BoundedSemaphore, Timer
import json
import os
import shutil
import signal
import socket
import ssl
import subprocess
import tempfile
import threading
import time
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlencode, urljoin

from .browser_policy import origin, public_ip
from .dispatch import Refused

SEARCH_ENDPOINT = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
MAX_BYTES = 256 * 1024
_DNS = ThreadPoolExecutor(max_workers=4, thread_name_prefix="research-dns")
_DNS_CAPACITY = BoundedSemaphore(4)


def resolve_host(host, port, *, type):
    if not _DNS_CAPACITY.acquire(blocking=False):
        raise Refused("browser_unavailable", 503)
    future = _DNS.submit(socket.getaddrinfo, host, port, type=type)
    future.add_done_callback(lambda _: _DNS_CAPACITY.release())
    try:
        return future.result(timeout=3)
    except FutureTimeout:
        raise Refused("browser_timeout", 408) from None


@contextmanager
def timed_connection(http, seconds):
    sock = http.sock

    def stop():
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    timer = Timer(seconds, stop)
    timer.start()
    try:
        yield
    finally:
        timer.cancel()


class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "template", "noscript"}:
            self.hidden += 1

    def handle_endtag(self, tag):
        if tag in {"script", "style", "template", "noscript"}:
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def _chromium():
    return next(
        (
            p
            for p in ("/usr/lib/chromium/chromium", "/usr/lib64/chromium-browser/chromium-browser")
            if Path(p).is_file()
        ),
        None,
    )


def _tools():
    return bool(_chromium() and shutil.which("bwrap") and shutil.which("prlimit"))


_TRIAL = b'<p id="t"></p><script>document.getElementById("t").textContent="amemo-trial-ok"</script>'
_trial = {"running": False, "result": None, "failed_at": 0.0}
_trial_lock = threading.Lock()
RETRY_AFTER = 600  # seconds after a failed trial before another one may start


def _run_trial():
    try:
        ok = b"amemo-trial-ok" in render(_TRIAL)
    except Exception:  # any failure of the sandbox, the browser or the renderer means "not available"
        ok = False
    with _trial_lock:
        _trial.update(result=ok, running=False, failed_at=0.0 if ok else time.monotonic())


def start_trial():
    """Start one trial render in the background, unless one runs, one succeeded or one failed too recently."""
    if not _tools():
        return
    with _trial_lock:
        if _trial["running"] or _trial["result"] is True:
            return
        if _trial["result"] is False and time.monotonic() - _trial["failed_at"] < RETRY_AFTER:
            return
        _trial["running"] = True
    threading.Thread(target=_run_trial, name="amemo-browser-trial", daemon=True).start()


def isolation_available():
    """Whether dynamic pages can run here, said before a research starts: True or False from one real render of a
    constant page through the same sandbox, None while the first trial has not finished. A success holds for the
    process; after a failure another trial may start when RETRY_AFTER has passed, off the request path."""
    if not _tools():
        return False
    start_trial()
    return _trial["result"]


def render(raw):
    """Run only the distribution's browser in a disposable, offline Linux mount/network namespace."""
    binary = _chromium()
    if not _tools():
        raise Refused("browser_isolation_unavailable", 409)
    with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryFile() as output:
        page = Path(tmp, "input.html")
        page.write_bytes(raw)
        cmd = [
            "prlimit",
            "--fsize=1048576",
            "--cpu=6",
            "--",
            "bwrap",
            "--unshare-all",
            "--die-with-parent",
            "--clearenv",
            "--setenv",
            "HOME",
            "/tmp",
            "--setenv",
            "PATH",
            "/usr/bin",
            "--ro-bind",
            "/usr",
            "/usr",
        ]
        for lib in ("/lib", "/lib64"):
            if Path(lib).exists():
                cmd += ["--ro-bind", lib, lib]
        renderer = Path(__file__).with_name("offline_renderer.py")
        cmd += [
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--tmpfs",
            "/tmp",
            "--ro-bind",
            str(page),
            "/input.html",
            "--ro-bind",
            str(renderer),
            "/renderer.py",
            "--setenv",
            "TMPDIR",
            "/tmp",
            "/usr/bin/python3",
            "-I",
            "/renderer.py",
            binary,
        ]
        try:
            proc = subprocess.Popen(
                cmd, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.DEVNULL, start_new_session=True
            )
            try:
                status = proc.wait(timeout=8)
            finally:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
        except (OSError, subprocess.SubprocessError):
            raise Refused("browser_isolation_unavailable", 409) from None
        if status or not 0 < output.tell() <= MAX_BYTES:
            raise Refused("browser_isolation_unavailable", 409)
        output.seek(0)
        return output.read()


def fetch(url, rules, *, dynamic=False, resolve=resolve_host, connect=socket.create_connection):
    try:
        return _fetch(url, rules, dynamic, resolve, connect)
    except Refused:
        raise
    except (TimeoutError, socket.timeout):
        raise Refused("browser_timeout", 408) from None
    except (OSError, http.client.HTTPException, LookupError, UnicodeError):
        raise Refused("browser_unavailable", 502) from None


def _fetch(url, rules, dynamic, resolve, connect):
    deadline = time.monotonic() + 10

    def remaining():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise Refused("browser_timeout", 408)
        return min(seconds, 3)

    for _ in range(5):
        parsed, host, port = origin(url, rules())
        rows = resolve(host, port, type=socket.SOCK_STREAM)
        addresses = [row[4][0] for row in rows]
        if not addresses or not all(public_ip(ip) for ip in addresses):
            raise Refused("site_blocked", 403)
        origin(url, rules())
        with (
            connect((addresses[0], port), timeout=remaining()) as sock,
            closing(http.client.HTTPConnection(host, port)) as upstream,
        ):
            if sock.getpeername()[0] != addresses[0]:
                raise Refused("site_blocked", 403)
            upstream.sock = (
                ssl.create_default_context().wrap_socket(sock, server_hostname=host) if port == 443 else sock
            )
            with timed_connection(upstream, max(0, deadline - time.monotonic())):
                origin(url, rules())
                upstream.request(
                    "GET",
                    (parsed.path or "/") + ("?" + parsed.query if parsed.query else ""),
                    headers={"Accept-Encoding": "identity", "User-Agent": "amemo-reader/1"},
                )
                with upstream.getresponse() as response:
                    if response.status in {301, 302, 303, 307, 308}:
                        dest = response.getheader("Location")
                        if not dest:
                            raise Refused("invalid_redirect")
                        url = urljoin(url, dest)
                        continue
                    mime = response.headers.get_content_type()
                    if (
                        response.status != 200
                        or mime not in {"text/html", "text/plain", "application/json"}
                        or response.getheader("Content-Encoding", "identity") != "identity"
                    ):
                        raise Refused("unsupported_document", 422)
                    raw = bytearray()
                    while len(raw) <= MAX_BYTES:
                        origin(url, rules())
                        remaining()
                        chunk = response.read1(8192)
                        if not chunk:
                            break
                        raw.extend(chunk)
                    if len(raw) > MAX_BYTES:
                        raise Refused("document_too_large", 413)
                    charset = response.headers.get_content_charset() or "utf-8"
        if dynamic and mime == "text/html":
            raw = render(raw)
            mime, charset = "text/plain", "utf-8"
        origin(url, rules())
        value = raw.decode(charset, errors="replace")
        if mime == "text/html":
            parser = VisibleText()
            parser.feed(value)
            value = " ".join(" ".join(parser.parts).split())
        return {"url": url, "text": value}
    raise Refused("redirect_limit")


def search(words, rules, *, reader=fetch):
    url = SEARCH_ENDPOINT + "?" + urlencode(
        {"query": words, "format": "json", "resultType": "core", "pageSize": 3}
    )
    try:
        response = reader(url, rules)
        items = json.loads(response["text"])["resultList"]["result"]
        hits = []
        for item in items[:3]:
            doi = item.get("doi")
            address = (
                "https://doi.org/" + doi
                if doi
                else "https://europepmc.org/article/" + item["source"] + "/" + item["id"]
            )
            origin(address, rules())
            parser = VisibleText()
            parser.feed(item.get("abstractText") or "")
            hits.append(
                {
                    "url": address,
                    "title": item["title"][:300],
                    "author": item.get("authorString", "")[:300],
                    "text": " ".join(parser.parts)[:1800],
                }
            )
        return hits
    except Refused:
        raise
    except (OSError, LookupError, TypeError, ValueError, http.client.HTTPException):
        raise Refused("browser_unavailable", 502) from None
