import { expect, type Page, test } from "@playwright/test";
import { openColumn } from "./frame";
import { MOCK_APP, stillProfile } from "./russian-profile";
import { chooseValue, selectButton } from "./select";

const E3 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

test.describe("English memory map", () => {
  test.use({ storageState: stillProfile(MOCK_APP) });

  test("opening the Memory Map from Home leaves its secondary controls collapsed", async ({ page }) => {
    await page.goto("./");
    await (await openColumn(page)).getByRole("link", { name: "Memory Map", exact: true }).click();
    await expect(page.locator(".home__line")).toHaveText("30 records · 35 links");
    const filters = page.getByRole("button", { name: "Filters", exact: true });
    await expect(filters).toHaveAttribute("aria-expanded", "false");
    const folder = selectButton(page, "Folder");
    await expect(folder).toBeHidden();
    await expect(page.getByRole("button", { name: "Fit", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "3D", exact: true })).toBeVisible();
    await filters.press("Enter");
    await expect(folder).toBeVisible();
    await expect(page.getByRole("group", { name: "Highlight on the map" })).toHaveCount(0);
    await folder.press("Escape");
    await expect(filters).toBeFocused();
    await expect(filters).toHaveAttribute("aria-expanded", "false");
  });

  test("overview and selection name the records shown", async ({ page, hasTouch }) => {
    await page.goto("./?view=map");
    await expect(page.locator(".home__line")).toHaveText("30 records · 35 links");
    await expect(page.getByRole("application")).toMatchAriaSnapshot(
      '- application "Memory Map. 31 records, 35 links. Arrows follow links, Enter opens, Esc clears"',
    );
    for (const [ref, card] of [
      [A3, "Selected record"],
      [E3, "Selected record"],
    ]) {
      await page.goto(`./?center=${ref}`);
      const map = page.getByRole("application", { name: /^Memory Map\. \d+ records/ });
      await map.press("ArrowRight");
      await expect(page.getByRole("region", { name: card })).toBeVisible();
      await expect(page.getByRole("button", { name: "Whole memory map" })).toBeVisible();
    }
    if (hasTouch) {
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect(page.locator("html")).toHaveAttribute("data-w", "wide");
      const back = page.getByRole("button", { name: "Whole memory map" });
      await expect(back).toHaveCSS("width", "44px");
      await expect(back).toHaveCSS("height", "44px");
    }
    await page.goto("./review");
    await expect(page.getByRole("heading", { name: "New", level: 1 })).toBeVisible();
  });

  test("a filter with no matches reports an empty map", async ({ page }) => {
    await page.goto("./?kind=absent-test-kind");
    await expect(page.getByText("Filtered map · 0 records · 0 links")).toBeVisible();
    await expect(page.getByRole("application")).toHaveAccessibleName(/^Memory Map\. 0 records, 0 links\./);
    const filters = page.getByRole("button", { name: /^Filters/ });
    await expect(filters).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("button", { name: "Remove the filter «absent-test-kind»" })).toBeVisible();
    await filters.press("Enter");
    const panel = page.getByRole("dialog", { name: "Filters" });
    await panel.getByRole("button", { name: "Clear filters" }).press("Enter");
    await panel.press("Escape");
    await expect(page.getByRole("button", { name: "Filters", exact: true })).toBeFocused();
    await expect(page.locator(".home__line")).toHaveText("30 records · 35 links");
    expect(new URL(page.url()).searchParams.has("kind")).toBe(false);
  });

  test("clearing a neighbourhood author filter preserves the overview folder", async ({ page }) => {
    await page.goto(`./?center=${E3}&folder=Archive&author=mine`);
    const author = page.getByRole("button", { name: "Remove the filter «Me»" });
    await author.click();
    await expect(author).toBeHidden();
    const query = new URL(page.url()).searchParams;
    expect(query.get("center")).toBe(E3);
    expect(query.get("folder")).toBe("Archive");
    expect(query.has("author")).toBe(false);
    await page.getByRole("button", { name: "Whole memory map" }).click();
    await expect(page.getByRole("button", { name: "Remove the filter «Archive»" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Filters/ })).toHaveAttribute("aria-expanded", "false");
  });

  test("filters open under their button without moving the map, on a phone in a sheet", async ({
    page,
    isMobile,
  }) => {
    await page.goto("./?view=map");
    const canvas = page.locator(".memory-map__canvas").first();
    await expect(canvas).toBeVisible();
    if (!isMobile) await expect(page.locator(".memory-map__tools")).toHaveCSS("right", "8px");
    const before = await canvas.boundingBox();
    const pill = page.getByRole("button", { name: "Filters", exact: true });
    const button = await pill.boundingBox();
    await pill.click();
    const filters = page.getByRole("dialog", { name: "Filters" });
    await expect(filters).toBeVisible();
    expect(await canvas.boundingBox()).toEqual(before);
    // measure where the panel rests
    const box = page.locator(isMobile ? ".modal" : ".uifilter__panel");
    await box.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const panel = await box.boundingBox();
    if (!panel || !button || !before) throw new Error("no layout");
    if (isMobile) {
      // the sheet stands on the lower edge and leaves the map above it in sight
      expect(panel.y + panel.height).toBeGreaterThanOrEqual((page.viewportSize()?.height ?? 0) - 1);
      expect(panel.y - before.y).toBeGreaterThan(before.height / 4);
      await filters.getByRole("button", { name: "Show" }).click();
      await expect(filters).toHaveCount(0);
      return;
    }
    expect(panel.y).toBeGreaterThanOrEqual(button.y + button.height);
    expect(panel.y - (button.y + button.height)).toBeLessThanOrEqual(8);
    expect(Math.abs(panel.x + panel.width - (button.x + button.width))).toBeLessThanOrEqual(2);
  });
});

type Handle = {
  screen: (id: string) => { x: number; y: number } | null;
  count: () => number;
  emit: (d: unknown) => void;
};

type Point3 = { x: number; y: number; z: number };
type LiveHandle = Handle & {
  positions: (ids: string[]) => Record<string, { x: number; y: number }>;
  world: (ids: string[]) => Record<string, Point3>;
  live: () => { running: boolean; scope: number };
};
const mapHandle = (page: Page) => ({
  world: (ids: string[]) =>
    page.evaluate((i) => (window as unknown as { __amemoMap: LiveHandle }).__amemoMap.world(i), ids),
  live: () => page.evaluate(() => (window as unknown as { __amemoMap: LiveHandle }).__amemoMap.live()),
});
const pointOf = (w: Record<string, Point3>, id: string) =>
  w[id] ?? { x: Number.NaN, y: Number.NaN, z: Number.NaN };
const shift = (a: Point3, b: Point3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Ждём, пока карта уложится и вернёт экранные координаты атома. */
async function placedNode(page: Page, id: string) {
  await expect
    .poll(
      () =>
        page.evaluate(
          (i) => (window as unknown as { __amemoMap?: Handle }).__amemoMap?.screen(i) ?? null,
          id,
        ),
      {
        timeout: 15_000,
      },
    )
    .not.toBeNull();
  // на телефоне карта ниже папок — сначала прокрутить к ней
  await page.getByRole("application").first().scrollIntoViewIfNeeded();
  // ждём, пока укладка остынет и вписывание закончится: атом стоит на месте
  const at = () =>
    page.evaluate((i) => (window as unknown as { __amemoMap: Handle }).__amemoMap.screen(i), id) as Promise<{
      x: number;
      y: number;
    }>;
  let prev = await at();
  for (let k = 0; k < 40; k++) {
    await page.waitForTimeout(250);
    const cur = await at();
    if (Math.hypot(cur.x - prev.x, cur.y - prev.y) < 0.5) {
      await page.waitForTimeout(500);
      const last = await at();
      if (Math.hypot(last.x - cur.x, last.y - cur.y) < 0.5) return last;
    }
    prev = cur;
  }
  return prev;
}

test("the selected point stays centred above the scrolling phone card", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 750 });
  // With a second crystal the map names the shapes of the visible ones.
  await page.addInitScript(() => {
    const before = window.fetch;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const answer = await before(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname !== "/api/v1/crystals" || !answer.ok) return answer;
      const body = await answer.json();
      const id = "00000000-0000-4000-8000-0000000000c2";
      body.crystals.push({ ...body.crystals[0], id, name: "Архив", main: false });
      return Response.json(body);
    };
  });
  await page.goto("./?view=map");
  await expect(page.locator(".home__foot")).toBeHidden();
  await expect(page.locator(".crylegend")).toBeVisible();
  const point = await placedNode(page, A3);
  await page.mouse.click(point.x, point.y);
  const card = page.locator(".home__card");
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /^Связи/ }).click();
  await expect(card.getByRole("list")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const node = (window as unknown as { __amemoMap: Handle }).__amemoMap.screen(id);
        const box = document.querySelector(".memory-map")?.getBoundingClientRect();
        const panel = document.querySelector(".home__card")?.getBoundingClientRect();
        const legend = document.querySelector(".crylegend")?.getBoundingClientRect();
        if (!node || !box || !panel || !legend || panel.height > box.height * 0.4 + 1) return false;
        return legend.bottom < panel.top && Math.abs(node.y - (box.top + panel.top) / 2) < 2;
      }, A3),
    )
    .toBe(true);
});

test("карта памяти: атом открывает карточку, «Открыть» ведёт на запись", async ({ page }) => {
  await page.goto("./?view=map");
  await expect(page.locator(".home__line")).toHaveText("30 записей · 35 связей");
  await expect(page.getByRole("application")).toMatchAriaSnapshot(
    '- application "Карта памяти. 31 запись, 35 связей. Стрелки — связи, Enter — открыть, Esc — сброс"',
  );
  const p = await placedNode(page, A3);
  await page.mouse.click(p.x, p.y);
  const card = page.getByRole("region", { name: "Выбранная запись" });
  await expect(card).toContainText("Погрешность влажности В-2: ±2 %");
  await card.getByRole("link", { name: "Открыть" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Погрешность влажности В-2: ±2 %" }),
  ).toBeVisible();
});

test("pan and zoom reuse the label layout until the camera stops", async ({ page, isMobile }) => {
  test.skip(isMobile, "pointer drag on the desktop");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("./?view=map");
  await placedNode(page, A3);
  const canvas = page.locator(".memory-map__canvas canvas").first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Missing map canvas");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 12, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 32, y);
  await canvas.evaluate((el) => {
    const ctx = (el as HTMLCanvasElement).getContext("2d");
    if (!ctx) throw new Error("Missing map context");
    const measure = ctx.measureText.bind(ctx);
    const fill = ctx.fillText.bind(ctx);
    el.addEventListener(
      "wheel",
      () => {
        el.dataset.measured = "no";
      },
      { capture: true, once: true },
    );
    ctx.measureText = (text) => {
      el.dataset.measured = "yes";
      return measure(text);
    };
    ctx.fillText = (...args) => {
      el.dataset.painted = "yes";
      if (el.dataset.measured === "no") el.dataset.reused = "yes";
      fill(...args);
    };
  });
  await page.mouse.move(box.x + 92, y, { steps: 4 });
  await expect(canvas).toHaveAttribute("data-painted", "yes");
  expect(await canvas.getAttribute("data-measured")).toBeNull();
  await page.mouse.up();
  await expect(canvas).toHaveAttribute("data-measured", "yes");
  await page.mouse.wheel(0, -100);
  await expect(canvas).toHaveAttribute("data-reused", "yes");
  await expect(canvas).toHaveAttribute("data-measured", "yes");
});

test("names are laid out again after two fingers, the first of them on a record", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "a gesture of a touch screen");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("./?view=map");
  const record = await placedNode(page, A3);
  const canvas = page.locator(".memory-map__canvas canvas").first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Missing map canvas");
  await canvas.evaluate((el) => {
    const ctx = (el as HTMLCanvasElement).getContext("2d");
    if (!ctx) throw new Error("Missing map context");
    const measure = ctx.measureText.bind(ctx);
    const fill = ctx.fillText.bind(ctx);
    ctx.measureText = (text) => {
      el.dataset.measured = "yes";
      return measure(text);
    };
    ctx.fillText = (...args) => {
      el.dataset.painted = "yes";
      fill(...args);
    };
  });
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: object[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints } as never);
  const first = { x: record.x, y: record.y, id: 1 };
  const second = { x: box.x + 24, y: box.y + 60, id: 2 };
  await touch("touchStart", [first]);
  await touch("touchStart", [first, second]);
  for (const step of [15, 30, 45]) await touch("touchMove", [first, { ...second, x: second.x + step }]);
  await expect(canvas).toHaveAttribute("data-painted", "yes");
  expect(await canvas.getAttribute("data-measured")).toBeNull();
  await touch("touchEnd", []);
  await expect(canvas).toHaveAttribute("data-measured", "yes");
  // nothing was chosen: a choice lays the names out too
  const card = page.getByRole("region", { name: "Выбранная запись" });
  await expect(card).toHaveCount(0);
  // the gesture is over: neither tap is taken for the end of a pan
  for (const [id, label] of [
    [A3, "Погрешность влажности В-2: ±2 %"],
    [E3, "Датчик влажности В-2"],
  ] as const) {
    const point = await placedNode(page, id);
    await page.touchscreen.tap(point.x, point.y);
    await expect(card.getByRole("heading")).toHaveText(label);
  }
});

test("перетаскивание: соседи идут следом, карта успокаивается и помнит место до конца сеанса", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "перетаскивание записи — жест указателем");
  await page.goto("./?view=map");
  const from = await placedNode(page, A3);
  const map = mapHandle(page);
  const before = await map.world([A3, E3]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 40, { steps: 12 });
  expect((await map.live()).running).toBe(true);
  await page.mouse.up();
  const released = Date.now();
  await expect.poll(async () => (await map.live()).running, { timeout: 5000, intervals: [50] }).toBe(false);
  expect(Date.now() - released).toBeLessThan(2500);
  const after = await map.world([A3, E3]);
  expect(shift(pointOf(after, A3), pointOf(before, A3))).toBeGreaterThan(10);
  expect(shift(pointOf(after, E3), pointOf(before, E3))).toBeGreaterThan(1);
  await page.waitForTimeout(500);
  expect(await map.world([A3, E3])).toEqual(after); // at rest nothing drifts
  // inside the app the moved place survives leaving the map and coming back
  const p = await placedNode(page, A3);
  await page.mouse.click(p.x, p.y);
  await page.getByRole("region", { name: "Выбранная запись" }).getByRole("link", { name: "Открыть" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.goBack();
  await expect.poll(async () => pointOf(await map.world([A3]), A3).x).toBe(pointOf(after, A3).x);
  // a reload starts a new session: the computed placement again
  await page.reload();
  await placedNode(page, A3);
  expect(pointOf(await map.world([A3]), A3)).toEqual(pointOf(before, A3));
});

test("при уменьшении движения карта перестраивается без анимации", async ({ page, isMobile }) => {
  test.skip(isMobile, "перетаскивание записи — жест указателем");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("./?view=map");
  const from = await placedNode(page, A3);
  const map = mapHandle(page);
  const before = await map.world([E3]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 40, { steps: 12 });
  expect(await map.world([E3])).toEqual(before); // no frames of motion while held
  await page.mouse.up();
  expect((await map.live()).running).toBe(false);
  expect(shift(pointOf(await map.world([E3]), E3), pointOf(before, E3))).toBeGreaterThan(1);
});

test("3D: перетаскивание тянет соседа, карта успокаивается", async ({ page, isMobile }) => {
  test.skip(isMobile, "перетаскивание записи — жест указателем");
  await page.goto("./?view=map");
  const app = page.getByRole("application");
  await app.getByRole("button", { name: "3D", exact: true }).click();
  const canvas = app.locator("canvas[data-engine]").first();
  await expect(canvas).toBeVisible();
  const map = mapHandle(page);
  const screenOf = async () =>
    (
      await page.evaluate(
        (id) => (window as unknown as { __amemoMap: LiveHandle }).__amemoMap.positions([id]),
        A3,
      )
    )[A3];
  // the first fit eases the camera: wait until the record stands still on screen
  let p = await screenOf();
  for (let k = 0; k < 20; k++) {
    await page.waitForTimeout(250);
    const q = await screenOf();
    if (p && q && Math.hypot(q.x - p.x, q.y - p.y) < 0.5) break;
    p = q;
  }
  const box = await canvas.boundingBox();
  if (!p || !box) throw new Error("the 3D map shows no record to drag");
  const before = await map.world([A3, E3]);
  await page.mouse.move(box.x + p.x, box.y + p.y);
  await page.mouse.down();
  await page.mouse.move(box.x + p.x + 60, box.y + p.y + 30, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await map.live()).running, { timeout: 5000, intervals: [50] }).toBe(false);
  const after = await map.world([A3, E3]);
  expect(shift(pointOf(after, A3), pointOf(before, A3))).toBeGreaterThan(1);
  expect(shift(pointOf(after, E3), pointOf(before, E3))).toBeGreaterThan(0.5);
});

test("старый адрес открывает всю карту без выделения", async ({ page }) => {
  // Observe the opacity of each batch painted by the real 2D canvas.
  const families = ["source", "work", "object"];
  await page.addInitScript((names: string[]) => {
    const proto = CanvasRenderingContext2D.prototype;
    proto.fill = new Proxy(proto.fill, {
      apply(fill, ctx: CanvasRenderingContext2D, args) {
        const { canvas, fillStyle, globalAlpha } = ctx;
        if (canvas.closest(".memory-map__canvas")) {
          const css = getComputedStyle(canvas);
          for (const family of names) {
            if (fillStyle === css.getPropertyValue(`--fam-${family}`).trim())
              canvas.dataset[family] = String(globalAlpha);
          }
        }
        return Reflect.apply(fill, ctx, args);
      },
    });
  }, families);
  await page.goto("./?f=object");
  const canvas = page.locator(".memory-map__canvas canvas").first();
  for (const family of families) await expect(canvas).toHaveAttribute(`data-${family}`, "1");
  await expect(page.getByRole("button", { name: "Фильтры", exact: true })).toBeVisible();
  await expect(page.locator(".home__chosen")).toHaveCount(0);
  await expect(page.locator(".home__line")).toHaveText("30 записей · 35 связей");
});

test("клавиатура: фокус на карте, стрелка выбирает, Enter открывает", async ({ page, isMobile }) => {
  test.skip(isMobile, "клавиатура — на компьютере");
  await page.goto(`./?center=${E3}`);
  await placedNode(page, E3);
  await page.getByRole("application", { name: /^Карта памяти\./ }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("region", { name: "Выбранная запись" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Выбранная запись" })).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/atom\//);
});

test("глубина 1 уменьшает окрестность; главная загружает весь проект одним запросом", async ({ page }) => {
  await page.goto(`./?center=${E3}`);
  await placedNode(page, E3);
  const before = await page.evaluate(() => (window as unknown as { __amemoMap: Handle }).__amemoMap.count());
  await page.getByRole("radio", { name: "Глубина 1" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __amemoMap: Handle }).__amemoMap.count()))
    .toBeLessThan(before);
  const graphRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/graph") graphRequests.push(url.searchParams.toString());
  });
  await page.goto("./?project=big");
  await expect(page.getByRole("application", { name: /^Карта памяти\. 420 / })).toBeVisible();
  expect(graphRequests).toHaveLength(1);
  expect(new URLSearchParams(graphRequests[0]).get("limit")).toBe("all");
});

test("запись: «Ещё» → «На карте» — карта вокруг неё", async ({ page }) => {
  await page.goto(`./atom/${A3}`);
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "На карте" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("center")).toBe(A3);
  const around = page.getByRole("application", { name: /^Карта памяти\. 8 записей/ });
  await expect
    .poll(async () => (await around.locator("canvas").first().boundingBox())?.height ?? 0)
    .toBeGreaterThan(200);
});

test("Вписать оставляет поля для всех записей большого 2D-графа в узком окне", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const graph = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/graph");
  await page.goto("./?project=big");
  const canvas = page.locator(".memory-map__canvas canvas").first();
  await expect(canvas).toBeVisible();
  await page.getByRole("button", { name: "Вписать" }).press("Enter");
  const data = (await (await graph).json()) as { nodes: { ref: string }[] };
  const ids = data.nodes.map((node) => node.ref);
  expect(ids).toHaveLength(420);
  await expect
    .poll(() =>
      canvas.evaluate((el, refs) => {
        const memoryMap = (window as unknown as { __amemoMap: Handle }).__amemoMap;
        const box = el.getBoundingClientRect();
        const padding = Math.min(96, Math.min(box.width, box.height) * 0.15) - 1;
        return refs.filter((ref) => {
          const point = memoryMap.screen(ref);
          return (
            point &&
            point.x >= box.left + padding &&
            point.x <= box.right - padding &&
            point.y >= box.top + padding &&
            point.y <= box.bottom - padding
          );
        }).length;
      }, ids),
    )
    .toBe(ids.length);
});

test("клавиша Вписать восстанавливает кадр после увеличения в 3D", async ({ page, isMobile }) => {
  test.skip(isMobile, "масштабирование колесом на компьютере");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("./?view=map");
  const mode = page.getByRole("button", { name: "3D", exact: true });
  await mode.press("Enter");
  const canvas = page.locator(".memory-map__canvas canvas[data-engine]").first();
  await expect(canvas).toBeVisible();
  const fit = page.getByRole("button", { name: "Вписать" });
  await fit.focus();
  // Дождаться двух одинаковых кадров: камера и WebGL уже показали исходную укладку.
  let framed = await canvas.screenshot();
  await expect
    .poll(async () => {
      const frame = await canvas.screenshot();
      const stable = frame.equals(framed);
      framed = frame;
      return stable;
    })
    .toBe(true);
  const box = await canvas.boundingBox();
  if (!box) throw new Error("3D canvas is missing");
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.7);
  await page.mouse.wheel(0, -600);
  await expect.poll(async () => (await canvas.screenshot()).equals(framed)).toBe(false);
  await fit.press("Space");
  await expect.poll(async () => (await canvas.screenshot()).equals(framed)).toBe(true);
});

test("новая запись загорается атомом", async ({ page }) => {
  await page.goto(`./?center=${E3}`);
  await placedNode(page, E3);
  const before = await page.evaluate(() => (window as unknown as { __amemoMap: Handle }).__amemoMap.count());
  await page.evaluate((e3) => {
    (window as unknown as { __amemoMap: Handle }).__amemoMap.emit({
      node: {
        id: "atm:new",
        label: "Новая заметка",
        kind: "note",
        family: "work",
        status: "draft",
        pending: false,
        degree: 1,
        depth: 1,
        r: 2.6,
      },
      links: [{ source: "atm:new", target: e3, rel: "about" }],
    });
  }, E3);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __amemoMap: Handle }).__amemoMap.count()))
    .toBe(before + 1);
  await expect(page.getByRole("region", { name: "Выбранная запись" })).toContainText("Новая заметка");
});

test("карта светлая в светлой теме и тёмная в тёмной", async ({ page }) => {
  const lightness = () =>
    page.evaluate(() => {
      // цвет фона карты из токена --map-bg, приведённого браузером
      const el = document.createElement("div");
      el.style.color = "var(--map-bg)";
      document.body.append(el);
      const c = getComputedStyle(el).color;
      el.remove();
      const ok = c.match(/oklch\(([\d.]+)(%?)/);
      if (ok?.[1]) return ok[2] ? Number(ok[1]) / 100 : Number(ok[1]);
      const rgb = c.match(/rgba?\((\d+)/);
      return rgb?.[1] ? Number(rgb[1]) / 255 : -1;
    });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("./?view=map");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await lightness()).toBeGreaterThan(0.85);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await lightness()).toBeLessThan(0.25);
});

test("карта памяти запоминает фильтр по виду при повторном открытии", async ({ page }) => {
  const count = () =>
    page.evaluate(() => (window as unknown as { __amemoMap?: Handle }).__amemoMap?.count() ?? 0);
  await page.goto("./?view=map");
  await expect.poll(count).toBeGreaterThan(0);
  const all = await count();
  await page.getByRole("button", { name: "Фильтры", exact: true }).click();
  await chooseValue(page, selectButton(page.getByRole("dialog", { name: "Фильтры" }), "Вид"), "parameter");
  await expect(page).toHaveURL(/kind=parameter/);
  await expect.poll(count).toBeLessThan(all);
  const some = await count();
  expect(some).toBeGreaterThan(0);
  await page.goto("./records");
  await page.goto("./?view=map");
  await expect(page).toHaveURL(/kind=parameter/);
  await expect.poll(count).toBe(some);
  await expect(page.getByRole("button", { name: /^Фильтры/ })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Убрать фильтр «Параметр»" }).click();
  await expect.poll(count).toBe(all);
});
