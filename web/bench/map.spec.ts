import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { expect, test } from "@playwright/test";

const nodes = Number(process.env.BENCH_NODES);
const first = "atm:01990000-0000-7000-8001-000000000000";
type MapHandle = { screen(id: string): { x: number; y: number } | null; count(): number };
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
  const input = page.getByRole("search").getByRole("combobox");
  for (let i = 0; i <= (nodes === 1138 ? 24 : 5); i++) {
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
    const label = `Memo${String(i).padStart(5, "0")}`;
    await input.focus();
    await page.evaluate(() =>
      document.addEventListener("input", () => performance.mark("search-entry"), {
        capture: true,
        once: true,
      }),
    );
    await input.fill(label);
    await page.waitForFunction(
      (wanted) => {
        if (
          !Array.from(document.querySelectorAll(".palette__label")).some(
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
    await input.press("Escape");
    await input.blur();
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
  if (nodes === 1138) {
    expect(metrics.focusP95).toBeLessThanOrEqual(200);
    expect(metrics.searchP95).toBeLessThanOrEqual(500);
    expect(pan.fps).toBeGreaterThanOrEqual(30);
  }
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
    const input = page.getByRole("search").getByRole("combobox");
    await input.fill("Memo00003");
    await expect(page.getByRole("option").filter({ hasText: "Memo00003" }).first()).toBeVisible();
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});
