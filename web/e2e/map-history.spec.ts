import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { connected } from "./catalyst";
import { openSearch } from "./find";
import { openColumn } from "./frame";
import { MOCK_APP, stillProfile } from "./russian-profile";
import { chooseValue, selectButton } from "./select";

test.use({ storageState: stillProfile(MOCK_APP), reducedMotion: "reduce" });

type Point = { x: number; y: number; z: number };
type Graph = {
  graphData(): object;
  centerAt(): Omit<Point, "z">;
  zoom(): number;
  cameraPosition?(): Point;
  controls(): { target: Point };
};
type Hook = { memoizedState?: { current?: Graph }; next?: Hook };
type Fiber = { return?: Fiber; memoizedState?: Hook };

// Inspect the mounted library through its React ref. All camera movement,
// selection and route changes in these tests go through the ordinary UI.
async function camera(page: Page) {
  return page.locator(".home .memory-map__canvas").evaluate((box) => {
    const key = Object.keys(box).find((key) => key.startsWith("__reactFiber$"));
    let fiber: Fiber | undefined = key ? (box as unknown as Record<string, Fiber>)[key] : undefined;
    for (; fiber; fiber = fiber.return) {
      for (let hook = fiber.memoizedState; hook; hook = hook.next) {
        const graph = hook.memoizedState?.current;
        if (typeof graph?.graphData !== "function") continue;
        if (graph.cameraPosition) {
          const eye = graph.cameraPosition();
          const target = graph.controls().target;
          return [eye.x, eye.y, eye.z, target.x, target.y, target.z];
        }
        const center = graph.centerAt();
        return [graph.zoom(), center.x, center.y];
      }
    }
    return [];
  });
}

async function moveCamera(page: Page, initial?: number[]) {
  const canvas = page.locator(".memory-map__canvas canvas").first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Missing map canvas");
  // The selected card covers most of the canvas on phones. Its left
  // gutter stays available for both the drag and the subsequent wheel.
  const x = box.x + box.width * 0.04;
  const y = box.y + box.height * 0.43;
  expect(await canvas.evaluate((el, p) => document.elementFromPoint(p.x, p.y) === el, { x, y })).toBe(true);
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Keyboard selection can put the eye near an orbit pole. Drag toward
  // the equator so OrbitControls can turn the camera through the full gesture.
  const dy = initial?.length === 6 ? box.height * 0.1 * ((initial[1] ?? 0) > (initial[4] ?? 0) ? -1 : 1) : 32;
  await page.mouse.move(x, y + dy, { steps: 6 });
  await page.mouse.up();
  await page.mouse.wheel(0, -485);
  await page.waitForTimeout(600); // Let the wheel gesture finish before taking the departure sample.
}

async function sample(page: Page, step: string) {
  const values = (await page.locator(".home .memory-map__canvas").count()) ? await camera(page) : [];
  const evidence = {
    url: page.url(),
    camera: values,
    focus: await page.evaluate(() => document.activeElement?.outerHTML.split(">")[0]),
    focusVisible: await page.evaluate(() => document.activeElement?.matches(":focus-visible")),
    selected: await page.evaluate(
      () => document.querySelector(".home__card a")?.getAttribute("href") ?? null,
    ),
  };
  const path = test.info().outputPath(step);
  await writeFile(`${path}.json`, JSON.stringify(evidence, null, 2));
  await page.screenshot({ path: `${path}.png` });
  return values;
}

async function expectRecord(page: Page, href: string) {
  await expect(page).toHaveURL(new RegExp(href));
  await expect(page.locator(".home")).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
}

// Make a quick Forward reproducible even on a fast GPU. React and the router
// mount Home normally; hold only animation frames until its canvas exists.
async function revisitBeforePaint(page: Page, mode: string) {
  const release = await page.evaluateHandle(() => {
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const held = new Map<number, FrameRequestCallback>();
    let id = 0;
    window.requestAnimationFrame = (callback) => {
      if (!location.pathname.endsWith("/ui/")) return request(callback);
      held.set(--id, callback);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      if (!held.delete(id)) cancel(id);
    };
    return () => {
      window.requestAnimationFrame = request;
      window.cancelAnimationFrame = cancel;
      for (const callback of held.values()) request(callback);
    };
  });
  try {
    await page.goBack();
    const canvas = mode === "3D" ? ".home canvas[data-engine]" : ".home canvas";
    await page.waitForFunction((selector) => !!document.querySelector(selector), canvas, { polling: 10 });
    await page.goForward();
    await page.waitForURL(/\/search\?/);
  } finally {
    await release.evaluate((resume) => resume());
    await release.dispose();
  }
}

function expectSameCamera(actual: number[], before: number[]) {
  expect(actual).toHaveLength(before.length);
  for (const [i, value] of before.entries()) expect(actual[i]).toBeCloseTo(value, 3);
}

for (const mode of ["2D", "3D"]) {
  test(`${mode} Back restores the filtered map selection, focus and moved camera by history entry`, async ({
    page,
  }) => {
    await page.goto("./?view=map");
    await expect(page.locator(".home canvas").first()).toBeVisible();
    await page.getByRole("button", { name: "Filters", exact: true }).press("Enter");
    const filters = page.getByRole("dialog", { name: "Filters" });
    await chooseValue(page, selectButton(filters, "Kind"), "parameter");
    await filters.press("Escape");
    await expect(filters).toHaveCount(0);
    await expect(page).toHaveURL(/kind=parameter/);
    const mapUrl = page.url();
    const memoryMap = page.getByRole("application");
    const three = memoryMap.getByRole("button", { name: "3D", exact: true });
    await expect(memoryMap).toHaveAccessibleName(/10 records/);
    if (mode === "3D") await three.click();
    await expect.poll(() => camera(page)).toHaveLength(mode === "3D" ? 6 : 3);
    await memoryMap.press("ArrowRight");
    const open = page.getByRole("link", { name: "Open", exact: true });
    const href = await open.getAttribute("href");
    if (!href) throw new Error("Missing record link");

    await page.waitForTimeout(250);
    const initial = await camera(page);
    await moveCamera(page, initial);
    const opener = mode === "3D" ? open : memoryMap;
    await opener.focus();
    const before = await sample(page, "before-record");
    if (mode === "2D") {
      expect(before[0]).toBeGreaterThan(initial[0] ?? 0);
      expect(before.slice(1)).not.toEqual(initial.slice(1));
    } else {
      const offset = (v: number[]) => v.slice(0, 3).map((eye, i) => eye - (v[i + 3] ?? 0));
      const a = offset(initial);
      const b = offset(before);
      const distance = Math.hypot(...a);
      expect(Math.hypot(...b)).toBeLessThan(distance);
      const cosine = a.reduce((sum, axis, i) => sum + axis * (b[i] ?? 0), 0) / (distance * Math.hypot(...b));
      expect(cosine).toBeLessThan(0.99);
    }
    await opener.press("Enter");
    await expectRecord(page, href);
    await page.goBack();
    await expect(page).toHaveURL(/kind=parameter/);
    await expect(page.locator(".home canvas").first()).toBeVisible();
    await page.waitForTimeout(500);
    const after = await sample(page, "back-home");
    await expect.soft(open).toHaveAttribute("href", href, { timeout: 1000 });
    await expect.soft(opener).toBeFocused({ timeout: 1000 });
    expect(await opener.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    expectSameCamera(after, before);

    if (mode === "2D") {
      const viewport = page.viewportSize();
      if (!viewport) throw new Error("Missing viewport");
      const canvas = page.locator(".home canvas").first();
      const width = await canvas.getAttribute("width");
      await page.setViewportSize({ width: viewport.width - 17, height: viewport.height - 23 });
      await expect.poll(() => canvas.getAttribute("width")).not.toBe(width);
      expectSameCamera(await camera(page), before);
      await page.setViewportSize(viewport);
      await expect.poll(() => canvas.getAttribute("width")).toBe(width);
      expectSameCamera(await camera(page), before);
    }

    await page.goForward();
    await expectRecord(page, href);
    await sample(page, "forward-record");
    await page.locator(".wordmark").click();
    const start = page.locator("textarea[data-home-input]");
    await expect(start).toBeVisible();
    await (await openColumn(page)).getByRole("link", { name: "Memory Map", exact: true }).click();
    await expect(page).toHaveURL(mapUrl);
    await expect(open).toHaveCount(0);
    await expect(three).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => camera(page)).toHaveLength(3);
    await page.waitForTimeout(300);
    const fresh = await sample(page, "fresh-home");
    expect(fresh).not.toEqual(before);
    await page.goBack();
    await expect(start).toBeVisible();
    await page.goBack();
    await expectRecord(page, href);
    await page.goBack();
    await expect(page).toHaveURL(/kind=parameter/);
    await expect(open).toHaveAttribute("href", href);
    await expect.poll(() => camera(page)).toHaveLength(before.length);
    await page.waitForTimeout(250);
    expectSameCamera(await sample(page, "back-original-home"), before);
    await page.goForward();
    await expectRecord(page, href);
    await page.goForward();
    await expect(start).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(mapUrl);
    await expect(open).toHaveCount(0);
    await expect.poll(() => camera(page)).toHaveLength(3);
    await page.waitForTimeout(250);
    expectSameCamera(await sample(page, "forward-fresh-home"), fresh);
  });
}

for (const mode of ["2D", "3D"]) {
  test(`returning from search restores the ${mode} camera and puts the keys on the map`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("./?tag=метео");
    await expect(page.locator(".home canvas").first()).toBeVisible();
    const mapUrl = page.url();
    if (mode === "3D") await page.getByRole("button", { name: "3D", exact: true }).click();
    await expect.poll(() => camera(page)).toHaveLength(mode === "3D" ? 6 : 3);
    await page.waitForTimeout(2500); // Sample after the normal-motion initial fit.
    await moveCamera(page);
    const before = await sample(page, "before-search");
    const field = await openSearch(page);
    await field.fill("amemo");
    await field.press("Shift+Enter");
    await expect(page).toHaveURL(/\/search\?/);
    await expect(page.getByRole("heading", { level: 1, name: /amemo/ })).toBeVisible();
    await expect(page.locator(".home")).toHaveCount(0);
    await sample(page, "search-results");
    await page.locator(".wordmark").focus();
    await revisitBeforePaint(page, mode);
    await page.goBack();
    await expect(page).toHaveURL(mapUrl);
    await expect(page.locator(".home canvas").first()).toBeVisible();
    await page.waitForTimeout(2500);
    expectSameCamera(await sample(page, "back-from-search"), before);
    await expect(page.getByRole("application")).toBeFocused();
  });
}

test("a vanished selected node releases keyboard navigation on the returned Home", async ({ page }) => {
  await page.goto("./?kind=parameter");
  const memoryMap = page.getByRole("application");
  await expect(page.locator(".home canvas").first()).toBeVisible();
  await memoryMap.press("ArrowRight");
  const open = page.getByRole("link", { name: "Open", exact: true });

  const href = await open.getAttribute("href");
  if (!href) throw new Error("Missing record link");
  await open.press("Enter");
  await expect(page.locator(".home")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // Only this disposable page's next overview response loses the selected
  // record. Advance data freshness so React Query refetches Home on return.
  await page.evaluate(
    (id) => {
      const fetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const res = await fetch(...args);
        if (!new URL(res.url).pathname.endsWith("/graph")) return res;
        const graph = await res.json();
        graph.nodes = graph.nodes.filter((n: { ref: string }) => n.ref !== id);
        graph.edges = graph.edges.filter((e: { src: string; dst: string }) => e.src !== id && e.dst !== id);
        return Response.json({ ...graph, total: graph.nodes.length });
      };
    },
    decodeURIComponent(href.split("/").at(-1) ?? ""),
  );
  await page.clock.setFixedTime(new Date(Date.now() + 120_000));
  await page.goBack();
  await expect(memoryMap).toHaveAccessibleName(/9 records/);
  await expect(open).toHaveCount(0);
  await expect(memoryMap).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/kind=parameter/);
  await page.keyboard.press("ArrowRight");
  await expect(open).toBeVisible();
  await expect(open).not.toHaveAttribute("href", href);
});

test("a map record goes into a question, and Back from its page restores the draft", async ({ page }) => {
  await connected(page);
  await page.goto("./?view=map&kind=parameter");
  const map = page.getByRole("application");
  await expect(page.locator(".home canvas").first()).toBeVisible();
  await map.press("ArrowRight");
  await map.getByRole("button", { name: "Add to question", exact: true }).click();
  await map.getByRole("button", { name: /Ask Catalyst/ }).click();
  const panel = page.locator("#agent-chat-panel");
  const field = panel.getByRole("textbox");
  await expect(field).toHaveValue(/^\[\[.+\]\]$/);
  await field.fill(`${await field.inputValue()}: is it enough?`);
  // on a touch screen Enter alone is a new line
  await field.press("Control+Enter");
  const source = panel.getByRole("article", { name: "Catalyst" }).getByRole("link");
  await expect(source).toBeVisible();
  // the next question is left half written
  await field.fill("A follow-up question");
  const before = await camera(page);
  const href = (await source.getAttribute("href")) ?? "";
  await source.click();
  await expect(page).toHaveURL((url) => url.href.includes(href));
  await page.goBack();
  await expect(field).toHaveValue("A follow-up question");
  await expect.poll(() => camera(page)).toHaveLength(before.length);
  expectSameCamera(await camera(page), before);
  await expect(map.getByRole("button", { name: "Add to question", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});
