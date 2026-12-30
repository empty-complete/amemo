"""A page with scripts inside a record: the block «```html run» (spec of the web interface, «Страница со скриптами»).

POST /run {html, theme} — the press of the person. The block waits in memory only and the answer names where it opens:
  this service under the other name of this computer (the page on 127.0.0.1 gets localhost, and the reverse), so that
  no cookie goes there and the browser may give the frame a process of its own. Only the person, and only from the
  page this very service gave: the interface at another address has no frame.
GET /run/<ticket> — the block in its wrapper: once, within TTL seconds, without a cookie; the ticket is the key. The
  headers leave the page its own drawing and counting: no network, no address of ours, no window, no form.
GET /desktop/word — the second lock of the Windows app: its bridge stands in every frame, so its commands, all but
  quitting, want a word that only the page of this service can read (keyfile.desktop_word, main.rs of the app).
A team server, a service with tokens and one open to the network have no such page (ui.run_port): 404."""
from __future__ import annotations

import errno
import secrets
import socket
import time

from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse
from starlette.routing import Route

from .. import keyfile
from ..limits import RUN_BYTES
from . import problems, session, ui
from .app import API
from .http_v1 import _body

TTL = 60.0                      # seconds a pressed block waits for its frame
WAITING = 4                     # pressed blocks that wait at once; the oldest goes
NO_STORE = {"Cache-Control": "no-store"}
POLICY = ("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; "
          "font-src data:; connect-src 'none'; webrtc 'block'; form-action 'none'; base-uri 'none'")
# --background, --foreground and --font of web/src/styles/theme.css: the frame looks like the text around it
THEMES = {"light": ("#faf9f6", "#302f2b"), "dark": ("#1b1b1a", "#eeede9")}
FONT = '"Segoe UI", system-ui, -apple-system, Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif'


class Waiting:
    """The pressed blocks by their tickets, in memory only."""

    def __init__(self, clock=time.monotonic) -> None:
        self.clock = clock
        self.pages: dict[str, tuple[float, str]] = {}

    def put(self, page: str) -> str:
        self._forget_old()
        while len(self.pages) >= WAITING:
            del self.pages[next(iter(self.pages))]
        ticket = secrets.token_urlsafe(32)
        self.pages[ticket] = (self.clock() + TTL, page)
        return ticket

    def take(self, ticket: str) -> str | None:
        self._forget_old()
        return self.pages.pop(ticket, (0.0, None))[1]

    def _forget_old(self) -> None:
        now = self.clock()
        self.pages = {ticket: kept for ticket, kept in self.pages.items() if kept[0] > now}


_taken: dict[int, socket.socket] = {}


def take_other_loopback(port: int) -> None:
    """A browser asks [::1] first for «localhost», and this service is only on 127.0.0.1: another program at that
    address would be given the ticket. The service holds the address as long as it lives and never answers there, so
    the browser goes on to 127.0.0.1. Held by somebody already — 409; a computer without IPv6 has nobody there."""
    if port in _taken:
        return
    try:
        sock = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
        try:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):              # Windows: nobody may share it
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            sock.bind(("::1", port))
        except OSError:
            sock.close()
            raise
    except OSError as e:
        if e.errno in (errno.EAFNOSUPPORT, errno.EADDRNOTAVAIL):
            return
        raise problems.Problem(409, "port_taken", f"another program holds [::1]:{port}") from None
    _taken[port] = sock


def wrapped(html: str, theme: str) -> str:
    """The block after the same policy as in the headers (a <meta> knows no sandbox and no frame-ancestors) and the
    ground, ink and letters of the theme."""
    ground, ink = THEMES[theme]
    return (f'<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{POLICY}">'
            f"<style>:root{{color-scheme:{theme};background:{ground};color:{ink};font:1rem/1.5 {FONT}}}</style>\n"
            f"{html}")


def headers(port: int) -> dict[str, str]:
    return {
        "Content-Security-Policy": f"sandbox allow-scripts; {POLICY}; frame-ancestors {' '.join(ui.addresses(port))}",
        "Connection-Allowlist": "()",
        "X-DNS-Prefetch-Control": "off",
        "X-Content-Type-Options": "nosniff",
        **NO_STORE,
    }


def _port(request: Request) -> int:
    port = ui.run_port(request)
    if port is None:
        raise problems.Problem(404, "not_found", "a page with scripts opens only in the amemo of this computer")
    return port


# both work in the event loop, one after another: Waiting needs no lock
async def press(request: Request) -> JSONResponse:
    session.person_only(request, "Opening a page with scripts")
    port = _port(request)
    own = ui.addresses(port)
    if request.headers.get("origin") not in own:
        raise problems.Problem(403, "bad_origin", "a page with scripts opens only beside the interface this service "
                               "gives at its own address")
    body = await _body(request)
    html, theme = body.get("html"), body.get("theme")
    if set(body) != {"html", "theme"} or not isinstance(html, str) or theme not in ("light", "dark"):
        raise problems.Problem(422, "invalid_request", "html (a text) and theme (light or dark) are required")
    try:
        size = len(html.encode())
    except UnicodeEncodeError:
        raise problems.Problem(422, "invalid_request", "html is not a text in UTF-8") from None
    if size > RUN_BYTES:
        raise problems.Problem(413, "too_large", f"a page with scripts is over {RUN_BYTES // 1024} KiB")
    other = own[1] if request.headers["origin"] == own[0] else own[0]
    if other == own[1]:
        take_other_loopback(port)
    ticket = request.app.state.run.put(wrapped(html, theme))
    return JSONResponse({"src": f"{other}{ui.RUN}{ticket}"}, headers=NO_STORE)


async def page(request: Request) -> HTMLResponse:
    port = _port(request)
    found = request.app.state.run.take(request.path_params["ticket"])
    if found is None:
        raise problems.Problem(404, "not_found", "this page was opened already or waited too long")
    return HTMLResponse(found, headers=headers(port))


def desktop_word(request: Request) -> JSONResponse:
    session.person_only(request, "The word of the app")
    try:
        word = keyfile.desktop_word(request.app.state.settings.state)
    except keyfile.KeyfileError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None
    return JSONResponse({"word": word}, headers=NO_STORE)


ROUTES = [
    Route(API + "/run", press, methods=["POST"]),
    Route(ui.RUN + "{ticket}", page, methods=["GET"]),
    Route(API + "/desktop/word", desktop_word, methods=["GET"]),
]
