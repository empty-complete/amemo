"""Time the GET requests of the main pages against a running service (the screens job, after the service started).

Every address is asked three times; the median goes to stdout and to <out>/request-times.json. The list is the fixed
one below (home, records, one record, search, map, review queue, Catalyst panel, settings, news, library tree) plus
every GET address the screens job recorded in <out>/requests.json, one per path pattern. When the scenes ran in parts
on several services, <out>/requests-by-service.json names the service of each part, and a recorded address is asked
at a service that recorded it: only that base has its ids. Exit 1 when a median is above --limit milliseconds (2000 by
default), when a request gets no answer or a 5xx, when an address of the fixed list does not answer 200, or when a
recorded address answers 404, unless the scenes mock it: it holds an id written in web/tools/ui-review.mjs or
web/src/mocks, or a hand-made one (…-0000-7000-8000-… of teamId(), …-5e1a-7d40-9f2e-… of the mocks and scenes),
or asks /api/v1/team/ or /api/v1/about (only a team server has them). The file is written in every case.

    python tools/time_requests.py http://127.0.0.1:8770 ui-review-out [--limit 2000]
"""
from __future__ import annotations

import argparse
import http.client
import http.cookiejar
import json
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

FIXED = (
    "/api/v1/base", "/api/v1/session", "/api/v1/maintenance", "/api/v1/maintenance/progress",
    "/api/v1/records", "/api/v1/records?limit=50", "/api/v1/records/{ref}", "/api/v1/records/{ref}/links",
    "/api/v1/search?q=%D0%B4%D0%B0%D1%82%D1%87%D0%B8%D0%BA", "/api/v1/graph", "/api/v1/review/queue",
    "/api/v1/review/stats", "/api/v1/review/items", "/api/v1/catalyst/dialogue/badge", "/api/v1/catalyst/jobs",
    "/api/v1/catalyst/policy", "/api/v1/catalyst/memory", "/api/v1/chat/agents", "/api/v1/chat/usage",
    "/api/v1/chat/providers", "/api/v1/crystals", "/api/v1/folders", "/api/v1/tags", "/api/v1/updates",
    "/api/v1/changes", "/api/v1/link-proposals", "/api/v1/connections", "/api/v1/cloud-access",
    "/api/v1/vocab/kind", "/api/v1/drafts", "/api/v1/tasks", "/api/v1/projects",
)
ID = re.compile(r"(?<=/)(?:(?:atm|ent|obj|mol)(?::|%3A))?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
                r"(?=/|$)", re.I)
# streams and long polls never answer in one piece; requests that change things are not GET
SKIP = ("/events", "/stream", "/download", "/content", "/transcribe")
# the channel of the windows (who edits, the talk) stays open for as long as the page does: /live/editing and
# /live/drafts beside it are ordinary answers
OPEN = ("/api/v1/live",)
LONGEST = 60                                  # seconds for one whole answer: a stream sends a sign of life for ever
WEB = Path(__file__).resolve().parent.parent / "web"
# the scenes and the mock data they serve: the ids written there are of mocked objects
SCENES = [WEB / "tools" / "ui-review.mjs", *sorted((WEB / "src" / "mocks").rglob("*.[tj]s*"))]
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
HANDMADE = re.compile(r"^[0-9a-f]{8}-(0000-7000-8000|5e1a-7d40-9f2e)-", re.I)


def mocked(path: str, ids: set[str]) -> bool:
    """A 404 that is not a fault: the scenes answer these addresses themselves (route.fulfill)."""
    return (path.startswith(("/api/v1/team/", "/api/v1/about"))
            or any(i.lower() in ids or HANDMADE.search(i) for i in UUID.findall(path)))


def pattern(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    return ID.sub(":id", parts.path)


# the page's own requests: the person cookie comes from GET /api/v1/session, as the interface gets it
# (no proxy: the service is on this machine, a proxy in the environment would only add its own time)
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                     urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
OPENER.addheaders = [("Sec-Fetch-Site", "same-origin"), ("Accept", "application/json")]


def ask(base: str, path: str) -> tuple[int, float]:
    start = time.perf_counter()
    try:
        with OPENER.open(base + path, timeout=LONGEST) as r:
            code = r.status
            while r.read1(1 << 16):
                if time.perf_counter() - start > LONGEST:
                    code = 0
                    break
    except urllib.error.HTTPError as e:
        code = e.code
    except (OSError, http.client.HTTPException):          # URLError and timeouts are OSError
        code = 0
    return code, (time.perf_counter() - start) * 1000


def main(argv=None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("base")
    p.add_argument("out")
    p.add_argument("--limit", type=float, default=2000)
    a = p.parse_args(argv)
    base, out = a.base.rstrip("/"), Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    ask(base, "/api/v1/session")
    ref = None
    try:
        with OPENER.open(base + "/api/v1/records?limit=1", timeout=60) as r:
            items = json.load(r).get("items") or []
            ref = items[0].get("ref") if items else None
    except (OSError, http.client.HTTPException, ValueError, AttributeError):
        pass
    wanted: dict[str, str] = {}
    fixed = set()
    for path in FIXED:
        if "{ref}" in path:
            if not ref:
                continue
            path = path.replace("{ref}", urllib.parse.quote(ref, safe=":"))
        wanted.setdefault(path, path)
        fixed.add(path)
    recorded = [f for f in [out / "requests.json"] if f.exists()]
    by_service = out / "requests-by-service.json"
    service_of: dict[str, str] = {}
    if by_service.exists():
        for service, urls in json.loads(by_service.read_text(encoding="utf-8")).items():
            for url in urls:
                service_of.setdefault(url, service.rstrip("/"))
    for service in sorted(set(service_of.values()) - {base}):
        ask(service, "/api/v1/session")
    seen = {pattern(v) + "?" + urllib.parse.urlsplit(v).query for v in wanted}
    for file in recorded:
        for url in json.loads(file.read_text(encoding="utf-8")):
            parts = urllib.parse.urlsplit(url)
            key = pattern(url) + "?" + parts.query
            if any(s in parts.path for s in SKIP) or parts.path in OPEN or key in seen:
                continue
            seen.add(key)
            path = parts.path + (f"?{parts.query}" if parts.query else "")
            wanted[path] = service_of.get(url, base)
    ids = {i.lower() for f in SCENES if f.is_file() for i in UUID.findall(f.read_text(encoding="utf-8"))}
    rows = []
    try:
        for path, at in wanted.items():
            at = base if path in fixed else at
            tries = [ask(at, path) for _ in range(3)]
            codes = sorted({c for c, _ in tries})
            rows.append({"path": path, "pattern": pattern(path), "status": tries[-1][0], "statuses": codes,
                         "fixed": path in fixed, "median_ms": round(statistics.median(t for _, t in tries), 1),
                         "times_ms": [round(t, 1) for _, t in tries], "base": at})
    finally:
        rows.sort(key=lambda r: -r["median_ms"])
        (out / "request-times.json").write_text(json.dumps({"limit_ms": a.limit, "requests": rows},
                                                           ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for r in rows:
        print(f"{r['median_ms']:9.1f} ms  {r['status']}  {r['path']}" + (f"  ({r['base']})" if r["base"] != base else ""))
    failed = False
    for label, bad in (
            (f"slower than {a.limit:.0f} ms", [r for r in rows if r["median_ms"] > a.limit]),
            ("no answer or a server error", [r for r in rows if any(c == 0 or c >= 500 for c in r["statuses"])]),
            ("not 200 on the fixed list", [r for r in rows if r["fixed"] and r["statuses"] != [200]]),
            ("404 at the service that recorded it", [r for r in rows if not r["fixed"] and 404 in r["statuses"]
                                                     and not mocked(r["path"], ids)])):
        if bad:
            failed = True
            print(f"{label}: " + ", ".join(f"{r['path']} ({'/'.join(map(str, r['statuses']))})" for r in bad),
                  file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
