"""deploy/team/Caddyfile: the proxy lets an idle connection to the service go before the service closes it. Caddy does
not repeat a POST that met a connection just closed; the person would see a 502."""
import inspect
import re
from pathlib import Path

import uvicorn

ROOT = Path(__file__).resolve().parents[1]


def test_the_proxy_drops_an_idle_connection_before_the_service_does():
    service = inspect.signature(uvicorn.Config).parameters["timeout_keep_alive"].default
    for name in ("deploy/team/Caddyfile", "docs/team-server.md"):
        text = (ROOT / name).read_text(encoding="utf-8")
        proxies = text.count("reverse_proxy amemo:8767 {")
        kept = [int(n) for n in re.findall(r"^\s*keepalive (\d+)s$", text, re.M)]
        assert proxies == len(kept) == 1, name
        assert kept[0] < service, name
