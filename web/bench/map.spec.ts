import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { expect, test } from "@playwright/test";

const nodes = Number(process.env.BENCH_NODES);
const first = "atm:01990000-0000-7000-8001-000000000000";
type Sky = { screen(id: string): { x: number; y: number } | null; count(): number };
type WindowWithSky = Window & { __amemoSky?: Sky };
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
      const sky = (window as WindowWithSky).__amemoSky;
      return sky?.count() === nodes && sky.screen(first);
    },
    { nodes, first },
    { timeout: 100_000 },
  );
  const canvas = page.locator(".sky__canvas canvas").first();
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
      const sky = (window as WindowWithSky).__amemoSky;
      let shown = 0;
      let previous = sky?.screen(first)?.x;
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
        const position = sky?.screen(first)?.x;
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
      document.addEventListener(
        "keydown",
        function listener(e) {
          if (e.code !== "KeyN" || !e.ctrlKey) return;
          performance.mark("capture-key");
          document.removeEventListener("keydown", listener, true);
        },
        true,
      );
    });
    const focused = page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const listener = (e: FocusEvent) => {
            if (!(e.target instanceof HTMLTextAreaElement) || !e.target.closest('[role="dialog"],dialog'))
              return;
            document.removeEventListener("focusin", listener, true);
            resolve(performance.now() - (performance.getEntriesByName("capture-key")[0]?.startTime ?? 0));
          };
          document.addEventListener("focusin", listener, true);
        }),
    );
    await page.keyboard.press("Control+n");
    const focusMs = await focused;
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
    const searchMs = await page.evaluate(async (wanted) => {
      while (
        !Array.from(document.querySelectorAll(".palette__label")).some(
          (el) => el.textContent === wanted && el.getBoundingClientRect().width > 0,
        )
      ) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      return performance.now() - (performance.getEntriesByName("search-entry").at(-1)?.startTime ?? 0);
    }, label);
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
