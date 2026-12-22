"""Time the GET requests of the main pages against a running service (the screens job, after the service started).

Every address is asked three times; the median goes to stdout and to <out>/request-times.json. The list is the fixed
one below (home, records, one record, search, map, review queue, Catalyst panel, settings, news, library tree) plus
every GET address the screens job recorded in <out>/requests.json, one per path pattern. Exit 1 when a median is above
--limit milliseconds (2000 by default).

    python tools/time_requests.py http://127.0.0.1:8770 ui-review-out [--limit 2000]
"""
from __future__ import annotations

import argparse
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


def pattern(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    return ID.sub(":id", parts.path)


# the page's own requests: the person cookie comes from GET /api/v1/session, as the interface gets it
OPENER = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
OPENER.addheaders = [("Sec-Fetch-Site", "same-origin"), ("Accept", "application/json")]


def ask(base: str, path: str) -> tuple[int, float]:
    start = time.perf_counter()
    try:
        with OPENER.open(base + path, timeout=60) as r:
            r.read()
            code = r.status
    except urllib.error.HTTPError as e:
        code = e.code
    except (urllib.error.URLError, TimeoutError):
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
    except (urllib.error.URLError, ValueError, AttributeError):
        pass
    wanted: dict[str, str] = {}
    for path in FIXED:
        if "{ref}" in path:
            if not ref:
                continue
            path = path.replace("{ref}", urllib.parse.quote(ref, safe=":"))
        wanted.setdefault(path, path)
    recorded = [f for f in [out / "requests.json"] if f.exists()]
    seen = {pattern(v) + "?" + urllib.parse.urlsplit(v).query for v in wanted}
    for file in recorded:
        for url in json.loads(file.read_text(encoding="utf-8")):
            parts = urllib.parse.urlsplit(url)
            key = pattern(url) + "?" + parts.query
            if any(s in parts.path for s in SKIP) or key in seen:
                continue
            seen.add(key)
            path = parts.path + (f"?{parts.query}" if parts.query else "")
            wanted[path] = path
    rows = []
    for path in wanted:
        tries = [ask(base, path) for _ in range(3)]
        rows.append({"path": path, "pattern": pattern(path), "status": tries[-1][0],
                     "median_ms": round(statistics.median(t for _, t in tries), 1),
                     "times_ms": [round(t, 1) for _, t in tries]})
    rows.sort(key=lambda r: -r["median_ms"])
    for r in rows:
        print(f"{r['median_ms']:9.1f} ms  {r['status']}  {r['path']}")
    (out / "request-times.json").write_text(json.dumps({"limit_ms": a.limit, "requests": rows}, ensure_ascii=False,
                                                       indent=2) + "\n", encoding="utf-8")
    over = [r for r in rows if r["median_ms"] > a.limit]
    if over:
        print(f"slower than {a.limit:.0f} ms: " + ", ".join(r["path"] for r in over), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
