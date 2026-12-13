# Capture fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A one-paragraph thought no longer appears three times, and the next slow «Запомнить» on the owner's machine leaves a log line that names the slow phase.

**Architecture:** Part 1 of [the 0.1.0a13 review](../specs/2026-12-08-amemo-ux-overhaul-design.md). The capture composer derives a short title from the first line; the record page hides «Суть» when it repeats the title. The service logs any request slower than one second with its phases (waiting for a pooled connection, the operation), and the composer sends its own phase durations in a request header that the service logs with a slow submit.

**Tech Stack:** React 19 + Vitest (web), Starlette + psycopg-pool + pytest (service). All tests run in GitHub Actions only (`AGENTS.md`).

**Evidence behind the decisions (measured on the owner's 0.1.0a13, 2026-12-08):** the service committed the note 3.4 s after the composer's device save, while checks 1–4 took 70–110 ms, the vector channel ~44 ms, the commit ~20 ms, Windows fsync ~5 ms, a new PostgreSQL connection 22–61 ms, `/chat/agents` ~35 ms. No server component explains the gap, so this plan instruments both sides instead of guessing a fix.

---

### Task 1: A short title for captured thoughts

**Files:**
- Create: `web/src/features/write/title.ts`
- Create: `web/src/features/write/title.test.ts`
- Modify: `web/src/features/write/QuickWrite.tsx` (the `label` line in `submit`)

- [ ] **Step 1: Write the failing test**

```ts
// web/src/features/write/title.test.ts
import { TITLE_MAX, titleOf } from "./title";

test("a short first line is the title as written", () => {
  expect(titleOf("Garden  \nmore")).toBe("Garden  ");
  expect(titleOf("Купить хлеб")).toBe("Купить хлеб");
});

test("a long paragraph is cut at a word boundary with an ellipsis", () => {
  const text =
    "Проект с авто SMM, тут есть эта Идея https://x.com/coolerwave/status/2128110226737877317, конечно очень плохо изложена";
  const title = titleOf(text);
  expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
  expect(title.endsWith("…")).toBe(true);
  expect(text.startsWith(title.slice(0, -1).trimEnd())).toBe(true);
});

test("a single word longer than the limit is cut inside the word", () => {
  const title = titleOf("x".repeat(200));
  expect(title).toBe(`${"x".repeat(TITLE_MAX - 1)}…`);
});
```

- [ ] **Step 2: Implement**

```ts
// web/src/features/write/title.ts
/** The service notes titles longer than this (amemo/check/level1.py LABEL_MAX). */
export const TITLE_MAX = 80;

/** Title of a captured thought: its first line, cut at a word boundary when it is longer than TITLE_MAX. */
export function titleOf(text: string): string {
  const line = text.split("\n")[0] ?? "";
  if (line.length <= TITLE_MAX) return line;
  const room = line.slice(0, TITLE_MAX - 1);
  const space = room.search(/\s\S*$/);
  return `${(space > TITLE_MAX / 2 ? room.slice(0, space) : room).trimEnd()}…`;
}
```

- [ ] **Step 3: Use it in the composer.** In `QuickWrite.tsx`, `submit()`, replace

```ts
    const label = { [slot]: body.trim().split("\n")[0] ?? "" };
```

with

```ts
    const label = { [slot]: titleOf(body.trim()) };
```

and add `import { titleOf } from "./title";`. `summary_plain: label` stays: the core `note` template requires it.

- [ ] **Step 4: Update the language test.** `QuickWrite.language.test.tsx:65` expects the first line; change it to `expect(payload?.label).toEqual({ [slot]: titleOf(text.trim()) });` and import `titleOf`.

- [ ] **Step 5: Lint and type-check** (`cd web && npx biome check src/features/write && npx tsc -b`), then commit:

```bash
git add web/src/features/write/title.ts web/src/features/write/title.test.ts web/src/features/write/QuickWrite.tsx web/src/features/write/QuickWrite.language.test.tsx
git commit -m "fix(capture): title a long thought by its opening words instead of the whole paragraph"
```

### Task 2: «Суть» is hidden when it repeats the title

**Files:**
- Create: `web/src/features/record/summary.ts`
- Create: `web/src/features/record/summary.test.ts`
- Modify: `web/src/features/record/Properties.tsx:89`, `web/src/features/record/RecordPage.tsx:200`

- [ ] **Step 1: Failing test**

```ts
// web/src/features/record/summary.test.ts
import { distinctSummary } from "./summary";

test("a summary equal to the title, ignoring spaces and a trailing ellipsis, is not shown", () => {
  expect(distinctSummary("Купить хлеб", "Купить хлеб ")).toBe("");
  expect(distinctSummary("Проект с авто…", "Проект с авто")).toBe("");
  expect(distinctSummary("Купить хлеб", "Хлеб нужен к ужину")).toBe("Хлеб нужен к ужину");
  expect(distinctSummary("Купить хлеб", "")).toBe("");
});
```

- [ ] **Step 2: Implement**

```ts
// web/src/features/record/summary.ts
const plain = (s: string) => s.replace(/…$/, "").replace(/\s+/g, " ").trim();

/** «Суть» worth a row: empty when it only repeats the title (quick capture stores the title there). */
export function distinctSummary(title: string, summary: string): string {
  return summary && plain(summary) !== plain(title) ? summary : "";
}
```

- [ ] **Step 3: Use it** where both files compute `summary`:

```ts
  const summary = distinctSummary(pickText(p.label, lang), pickText(p.summary_plain ?? p.description, lang));
```

(import from `./summary`; `pickText` and `p.label` are already used in both files).

- [ ] **Step 4: Lint, type-check, commit** `fix(record): hide «Суть» when it only repeats the title`.

### Task 3: The service names slow requests and their phases

**Files:**
- Create: `amemo/service/timing.py`
- Modify: `amemo/service/app.py` (middleware list, `connection()`)
- Modify: `amemo/service/http_v1.py` (`_call`)
- Test: `tests/test_service_timing.py`

- [ ] **Step 1: Failing test**

```python
# tests/test_service_timing.py
import logging

from amemo.service import timing


def test_a_slow_request_logs_its_phases(caplog):
    with caplog.at_level(logging.INFO, logger="amemo.service"):
        with timing.request("POST", "/api/v1/submit", slow_ms=0, client="device=12;key=1") as t:
            with t.phase("pool"):
                pass
            with t.phase("operation"):
                pass
    [line] = [r.getMessage() for r in caplog.records if r.getMessage().startswith("slow request")]
    assert "POST /api/v1/submit" in line and "pool=" in line and "operation=" in line
    assert "client[device=12;key=1]" in line


def test_a_fast_request_logs_nothing(caplog):
    with caplog.at_level(logging.INFO, logger="amemo.service"):
        with timing.request("GET", "/health", slow_ms=10_000, client=None):
            pass
    assert not [r for r in caplog.records if r.getMessage().startswith("slow request")]


def test_client_phases_are_sanitised():
    assert timing.client_phases("device=12;key=1") == "device=12;key=1"
    assert timing.client_phases("x" * 500) is None
    assert timing.client_phases("device=1\nfake log") is None
```

- [ ] **Step 2: Implement `amemo/service/timing.py`**

```python
"""Slow-request log: a request over SLOW_MS writes one line with its phases (and the client's own phases)."""
from __future__ import annotations

import contextvars
import logging
import re
import time
from contextlib import contextmanager

log = logging.getLogger("amemo.service")
SLOW_MS = 1000
HEADER = "x-amemo-client-phases"
_CLIENT = re.compile(r"[a-z_]{1,24}=\d{1,7}(;[a-z_]{1,24}=\d{1,7}){0,11}")
_current: contextvars.ContextVar[_Request | None] = contextvars.ContextVar("amemo_request_timing", default=None)


def client_phases(value: str | None) -> str | None:
    """Only `name=ms;name=ms` from the browser reaches the log."""
    return value if value and len(value) <= 300 and _CLIENT.fullmatch(value) else None


class _Request:
    def __init__(self):
        self.phases: dict[str, float] = {}

    @contextmanager
    def phase(self, name: str):
        start = time.perf_counter()
        try:
            yield
        finally:
            self.phases[name] = self.phases.get(name, 0.0) + (time.perf_counter() - start) * 1000


@contextmanager
def request(method: str, path: str, *, slow_ms: int = SLOW_MS, client: str | None = None):
    t = _Request()
    token = _current.set(t)
    start = time.perf_counter()
    try:
        yield t
    finally:
        _current.reset(token)
        total = (time.perf_counter() - start) * 1000
        if total >= slow_ms:
            parts = " ".join(f"{k}={v:.0f}ms" for k, v in t.phases.items())
            extra = f" client[{client}]" if client else ""
            log.info("slow request %s %s %.0fms %s%s", method, path, total, parts, extra)


@contextmanager
def phase(name: str):
    """A phase of the current request; outside a timed request it does nothing."""
    t = _current.get()
    if t is None:
        yield
        return
    with t.phase(name):
        yield


class Middleware:
    """Pure ASGI: times http requests to /api/; contextvars carry the timer into the thread pool."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers") or [])
        client = client_phases(headers.get(HEADER.encode(), b"").decode("latin-1") or None)
        with request(scope["method"], scope["path"], client=client):
            await self.app(scope, receive, send)
```

- [ ] **Step 3: Wire it.** In `amemo/service/app.py` put `Middleware(timing.Middleware)` first in the `middleware=[...]` list (import `from . import timing`). In `connection()` wrap the pool checkout:

```python
def connection(request: Request):
    language = lang.from_header(request.headers.get("accept-language"))
    with timing.phase("pool"):
        conn_cm = request.app.state.pool.connection()
        conn = conn_cm.__enter__()
    try:
        with lang.using(language):
            yield conn
    except BaseException as e:
        if not conn_cm.__exit__(type(e), e, e.__traceback__):
            raise
    else:
        conn_cm.__exit__(None, None, None)
```

In `http_v1._call`, time the operation: `with timing.phase("operation"): return operation(conn)`. `run_in_threadpool` copies the context, so the phase lands in the request's timer. Add `x-amemo-client-phases` to the CORS/allowed request headers only if the service restricts request headers (it does not today).

- [ ] **Step 4: Commit** `feat(service): log slow requests with pool and operation time`.

### Task 4: The composer reports its own phases with the submit

**Files:**
- Modify: `web/src/features/write/QuickWrite.tsx` (`submit`), `web/src/features/write/captureSubmission.ts` (`submitAtom`, `submitCapture`)
- Test: `web/src/features/write/QuickWrite.test.tsx` (append)

- [ ] **Step 1: Failing test (append)**

```ts
test("the submit carries the composer's phase durations for the service's slow-request log", async () => {
  const seen: string[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      seen.push(request.headers.get("x-amemo-client-phases") ?? "");
      return HttpResponse.json(submitted("atm:0193b7c2-5e1a-7d40-9f2e-0000000000aa"));
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<QuickWrite about={null} />);
  await user.type(screen.getByRole("textbox"), "Короткая мысль");
  await user.click(screen.getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(seen).toHaveLength(1));
  expect(seen[0]).toMatch(/^device=\d+;session=\d+;key=\d+$/);
});
```

Use the file's existing imports and its existing `submitted(...)`-style response helper; if the file has none, return the same JSON the neighbouring tests return for `/submit`.

- [ ] **Step 2: Implement.** In `submit()` record `performance.now()` before `writeDevice`, after it, after `qc.fetchQuery(q.session())`; pass `phases: { device, session }` to `submitCapture`, which measures `key` around `deliveryKey` and sends `x-amemo-client-phases: device=…;session=…;key=…` (integers, ms) through `api.POST("/submit", { body, headers })`.

- [ ] **Step 3: Lint, type-check, commit** `feat(capture): send the composer's phase timings with a submit`.

### Task 5: Push and verify

- [ ] Push `feat/ux-overhaul`, open a draft PR to `main`, and wait for `ci`, `web`, `desktop` to pass. Fix failures by reading their logs.
