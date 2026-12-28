import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { expect, test } from "@playwright/test";
import { openSearch, searchField } from "../e2e/find";

const nodes = Number(process.env.BENCH_NODES);
const first = "atm:01990000-0000-7000-8001-000000000000";
const atom = (i: number) => `atm:01990000-0000-7000-8001-${i.toString(16).padStart(12, "0")}`;
const neighbour = atom(1);
const far = atom(500);
type MapHandle = {
  screen(id: string): { x: number; y: number } | null;
  count(): number;
  world(ids: string[]): Record<string, { x: number; y: number; z: number }>;
  live(): { running: boolean; scope: number };
};
type WindowWithMap = Window & { __amemoMap?: MapHandle };
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  mkdirSync("benchmark-results", { recursive: true });
  await page
    .screenshot({
      path: `benchmark-results/failed-${nodes}-${info.title.slice(0, 24).replace(/\W+/g, "-")}.png`,
    })
    .catch(() => {});
});
const p95 = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] ?? Infinity;

test("map pan, capture focus and first visible search hit in a warm window", async ({ page, browser }) => {
  const started = Date.now();
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/graph");
  await page.goto("./?view=map");
  const graph = await (await response).json();
  expect(graph.nodes.length).toBe(nodes);
  expect(graph.truncated).toBe(false);
  await page.waitForFunction(
    ({ nodes, first }) => {
      const memoryMap = (window as WindowWithMap).__amemoMap;
      return memoryMap?.count() === nodes && memoryMap.screen(first);
    },
    { nodes, first },
    { timeout: 100_000 },
  );
  const canvas = page.locator(".memory-map__canvas canvas").first();
  await expect(canvas).toBeVisible();
  const loadMs = Date.now() - started;
  const box = await canvas.boundingBox();
  if (!box) throw Error("map has no drawing area");
  const x = box.x + 15;
  const y = box.y + 15;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const pan = await page.evaluate(
    async ({ first, x, y }) => {
      const memoryMap = (window as WindowWithMap).__amemoMap;
      let shown = 0;
      let previous = memoryMap?.screen(first)?.x;
      const intervals: number[] = [];
      let last = await new Promise<number>((r) => requestAnimationFrame(r));
      const start = last;
      let frames = 0;
      while (last - start < 3000) {
        frames++;
        window.dispatchEvent(
          new MouseEvent("mousemove", {
            view: window,
            bubbles: true,
            cancelable: true,
            buttons: 1,
            clientX: x + 120 - Math.abs(120 - ((frames * 3) % 240)),
            clientY: y,
          }),
        );
        const next = await new Promise<number>((r) => requestAnimationFrame(r));
        const position = memoryMap?.screen(first)?.x;
        if (position != null && previous != null && Math.abs(position - previous) > 0.01) shown++;
        previous = position;
        intervals.push(next - last);
        last = next;
      }
      return { movedFrames: shown, fps: (1000 * shown) / (last - start), intervals };
    },
    { first, x, y },
  );
  await page.mouse.up();
  const focus: number[] = [];
  const search: number[] = [];
  const input = searchField(page);
  for (let i = 0; i <= 24; i++) {
    await page.evaluate(() => {
      performance.clearMarks("capture-key");
      performance.clearMarks("capture-focused");
      // the shell takes Ctrl+N on window in the capture phase and stops it there, so mark it on window too
      window.addEventListener(
        "keydown",
        function listener(e) {
          if (e.code !== "KeyN" || !e.ctrlKey) return;
          performance.mark("capture-key");
          window.removeEventListener("keydown", listener, true);
        },
        true,
      );
      document.addEventListener(
        "focusin",
        function listener(e) {
          if (!(e.target instanceof HTMLTextAreaElement) || !e.target.closest('[role="dialog"],dialog'))
            return;
          performance.mark("capture-focused");
          document.removeEventListener("focusin", listener, true);
        },
        true,
      );
    });
    await page.keyboard.press("Control+n");
    await expect(page.getByRole("dialog").locator("textarea")).toBeFocused();
    const focusMs = await page.evaluate(
      () => performance.measure("key-to-focus", "capture-key", "capture-focused").duration,
    );
    await page.keyboard.press("Escape");
    // Ctrl+K opens nothing over another window
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // from the middle: the first and the last may stand among the recent ones already
    const label = `Memo${String(500 + i).padStart(5, "0")}`;
    await page.keyboard.press("Control+k");
    await expect(input).toBeFocused();
    await page.evaluate(() =>
      document.addEventListener("input", () => performance.mark("search-entry"), {
        capture: true,
        once: true,
      }),
    );
    // all letters at once: no row has come for the first of them
    await input.fill(label);
    await page.waitForFunction(
      (wanted) => {
        if (
          !Array.from(document.querySelectorAll(".frow__name > :first-child")).some(
            (el) => el.textContent === wanted && el.getBoundingClientRect().width > 0,
          )
        )
          return false;
        performance.mark("visible-hit");
        return true;
      },
      label,
      { polling: "raf", timeout: 5000 },
    );
    const searchMs = await page.evaluate(
      () => performance.measure("entry-to-hit", "search-entry", "visible-hit").duration,
    );
    if (i) {
      focus.push(focusMs);
      search.push(searchMs);
    }
    // the words go first, then the window
    await input.press("Escape");
    await input.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  const metrics = {
    nodes,
    edges: graph.edges.length,
    loadMs,
    focusP95: p95(focus),
    searchP95: p95(search),
    panFps: pan.fps,
    focus,
    search,
    pan,
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    ramBytes: totalmem(),
    browser: browser.version(),
    viewport: page.viewportSize(),
    dpr: await page.evaluate(() => devicePixelRatio),
  };
  mkdirSync("benchmark-results", { recursive: true });
  writeFileSync(`benchmark-results/map-${nodes}.json`, JSON.stringify(metrics, null, 2));
  console.log(
    `${nodes} atoms, ${metrics.edges} links: capture p95 ${metrics.focusP95} ms, search p95 ${metrics.searchP95} ms, pan ${pan.fps.toFixed(1)} fps`,
  );
  expect(pan.movedFrames).toBeGreaterThan(0);
  // from the letters to the row on the screen, however many records there are
  expect(metrics.searchP95).toBeLessThanOrEqual(250);
  if (nodes === 1138) {
    expect(metrics.focusP95).toBeLessThanOrEqual(200);
    expect(pan.fps).toBeGreaterThanOrEqual(30);
  }
});

test("dragging a record moves its neighbours at 30 frames per second", async ({ page }) => {
  await page.goto("./?view=map");
  await page.waitForFunction(
    ({ nodes, first }) => {
      const map = (window as WindowWithMap).__amemoMap;
      return map?.count() === nodes && map.screen(first);
    },
    { nodes, first },
    { timeout: 100_000 },
  );
  await page.waitForTimeout(1500); // the first fit eases for 400 ms
  const at = await page.evaluate((id) => (window as WindowWithMap).__amemoMap?.screen(id) ?? null, first);
  if (!at) throw Error("the dragged record has no screen position");
  const world = (ids: string[]) =>
    page.evaluate((i) => (window as WindowWithMap).__amemoMap?.world(i) ?? {}, ids);
  const before = await world([neighbour, far]);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  const drag = await page.evaluate(
    async ({ first, at }) => {
      const map = (window as WindowWithMap).__amemoMap;
      let previous = map?.screen(first);
      let moved = 0;
      let scope = 0;
      const intervals: number[] = [];
      let last = await new Promise<number>((r) => requestAnimationFrame(r));
      const start = last;
      let frames = 0;
      while (last - start < 3000) {
        frames++;
        const t = frames / 30;
        // d3-drag listens on the window after mousedown, as d3-zoom does in the pan test above
        window.dispatchEvent(
          new MouseEvent("mousemove", {
            view: window,
            bubbles: true,
            cancelable: true,
            buttons: 1,
            clientX: at.x + 80 * Math.sin(t),
            clientY: at.y + 40 * Math.sin(2 * t),
          }),
        );
        const next = await new Promise<number>((r) => requestAnimationFrame(r));
        const position = map?.screen(first);
        if (position && previous && Math.hypot(position.x - previous.x, position.y - previous.y) > 0.01)
          moved++;
        previous = position;
        scope = Math.max(scope, map?.live().scope ?? 0);
        intervals.push(next - last);
        last = next;
      }
      return { movedFrames: moved, fps: (1000 * moved) / (last - start), scope, intervals };
    },
    { first, at },
  );
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => (window as WindowWithMap).__amemoMap?.live().running), { timeout: 5000 })
    .toBe(false);
  const after = await world([neighbour, far]);
  const shift = (id: string) => {
    const a = after[id];
    const b = before[id];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : Number.NaN;
  };
  const metrics = { nodes, dragFps: drag.fps, scope: drag.scope, neighbourShift: shift(neighbour), drag };
  mkdirSync("benchmark-results", { recursive: true });
  writeFileSync(`benchmark-results/drag-${nodes}.json`, JSON.stringify(metrics, null, 2));
  console.log(`${nodes} atoms: drag ${drag.fps.toFixed(1)} fps, ${drag.scope} records moving`);
  expect(shift(neighbour)).toBeGreaterThan(1);
  expect(shift(far)).toBe(0);
  expect(drag.scope).toBeGreaterThan(1);
  expect(drag.scope).toBeLessThanOrEqual(600); // LIVE_CAP: two hops around the hub, not the whole map
  // 10 000 atoms: every drag frame repaints 22 260 links and 10 000 records, as a pan does; the rate is recorded in
  // drag-10000.json and the log line above, not held to the 30 fps of the 1138-atom map
  if (nodes === 1138) expect(drag.fps).toBeGreaterThanOrEqual(30);
});

test("capture and local search remain usable while the full map is arriving", async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/v1\/graph\?/, async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  const fetching = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/v1/graph");
  try {
    await page.goto("./?view=map", { waitUntil: "domcontentloaded" });
    await fetching;
    await page.keyboard.press("Control+n");
    const editor = page.getByRole("dialog").getByRole("textbox").first();
    await expect(editor).toBeFocused();
    await page.keyboard.press("Escape");
    const found = await (await page.request.get("/api/v1/search?q=Memo00003&limit=5")).json();
    expect(JSON.stringify(found), "the service finds the record without the map").toContain("Memo00003");
    await (await openSearch(page)).fill("Memo00003");
    await expect(page.getByRole("option").filter({ hasText: "Memo00003" }).first()).toBeVisible();
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});
