import { expect, type Page, test } from "@playwright/test";
import { MOCK_APP, stillProfile } from "./russian-profile";
import { chooseValue, selectButton } from "./select";

const E3 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

test.describe("English memory map", () => {
  test.use({ storageState: stillProfile(MOCK_APP) });

  test("opening the Memory Map from Home leaves its secondary controls collapsed", async ({ page }) => {
    await page.goto("./");
    await page.getByRole("link", { name: "Memory Map", exact: true }).click();
    await expect(page.locator(".home__line")).toHaveText("31 records");
    const filters = page.getByRole("button", { name: "Filters", exact: true });
    await expect(filters).toHaveAttribute("aria-expanded", "false");
    const review = page.getByRole("button", { name: "Awaiting a decision" });
    const folder = selectButton(page, "Folder");
    const switches = page.getByRole("toolbar", { name: "Highlight on the map" });
    for (const control of [review, folder, switches]) await expect(control).toBeHidden();
    await expect(page.getByRole("button", { name: "Fit", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "3D", exact: true })).toBeVisible();
    await filters.press("Enter");
    for (const control of [review, folder, switches]) await expect(control).toBeVisible();
    await folder.press("Escape");
    await expect(filters).toBeFocused();
    await expect(filters).toHaveAttribute("aria-expanded", "false");
  });

  test("overview and selection name the records shown", async ({ page }) => {
    await page.goto("./?view=map");
    await expect(page.locator(".home__line")).toHaveText("31 records");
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
    await page.goto("./review");
    await expect(page.getByRole("heading", { name: /Review/, level: 1 })).toBeVisible();
  });

  test("a filter with no matches reports an empty map", async ({ page }) => {
    await page.goto("./?kind=absent-test-kind");
    await expect(page.getByText("Filtered map · 0 records")).toBeVisible();
    await expect(page.getByRole("application")).toHaveAccessibleName(/^Memory Map\. 0 records, 0 links\./);
    await expect(page.getByRole("button", { name: "Filters", exact: true })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(page.getByText("Kind · absent-test-kind", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Filters", exact: true })).toHaveAccessibleDescription(
      "Kind · absent-test-kind",
    );
    await page.getByRole("button", { name: "Clear filters" }).press("Enter");
    await expect(page.getByRole("button", { name: "Filters", exact: true })).toBeFocused();
    await expect(page.locator(".home__line")).toHaveText("31 records");
    expect(new URL(page.url()).searchParams.has("kind")).toBe(false);
  });

  test("clearing a neighbourhood highlight preserves the overview folder", async ({ page }) => {
    await page.goto(`./?center=${E3}&folder=Archive&f=object&pending=true`);
    await expect(page.getByText("Highlighted · Objects, Awaiting a decision")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.getByRole("button", { name: "Clear filters" })).toBeHidden();
    const query = new URL(page.url()).searchParams;
    expect(query.get("center")).toBe(E3);
    expect(query.get("folder")).toBe("Archive");
    expect(query.has("pending")).toBe(false);
    expect(query.has("f")).toBe(false);
    await page.getByRole("button", { name: "Whole memory map" }).click();
    await expect(page.getByText("Folder · Archive")).toBeVisible();
    await expect(page.getByRole("button", { name: "Filters", exact: true })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  /** This scenario looks at the motion itself: the page moves as it does for a person. */
  const moving = (page: Page) => page.addInitScript(() => localStorage.removeItem("amemo.motion"));

  test("statistics open over the map without moving it", async ({ page }) => {
    await moving(page);
    await page.goto("./?view=map&project=roles");
    const canvas = page.locator(".memory-map__canvas").first();
    await expect(canvas).toBeVisible();
    const before = await canvas.boundingBox();
    await page.getByRole("button", { name: "Statistics", exact: true }).click();
    const stats = page.getByRole("region", { name: "Statistics", exact: true });
    await expect(stats).toContainText("Records");
    expect(await canvas.boundingBox()).toEqual(before);
    expect(await stats.evaluate((el) => getComputedStyle(el).transitionDuration)).not.toBe("0s");
  });

  test("with reduced motion the panels only fade in", async ({ page }) => {
    await moving(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("./?view=map&project=roles");
    await page.getByRole("button", { name: "Statistics", exact: true }).click();
    const stats = page.getByRole("region", { name: "Statistics", exact: true });
    await expect(stats).toBeVisible();
    const moves = await stats.evaluate((el) => {
      const { transitionProperty, transitionDuration } = getComputedStyle(el);
      return { what: transitionProperty, time: transitionDuration.split(", ")[0] };
    });
    expect(moves).toEqual({ what: "opacity, color, background-color, border-color", time: "0.12s" });
  });

  test("the author dropdown is as tall as the map header buttons", async ({ page, isMobile }) => {
    test.skip(isMobile, "touch screens use 44 px targets");
    await page.goto("./?view=map");
    const select = await page
      .locator("main")
      .getByRole("button", { name: /Whose records/ })
      .boundingBox();
    const stats = await page.getByRole("button", { name: "Statistics", exact: true }).boundingBox();
    expect(Math.abs((select?.height ?? 0) - (stats?.height ?? 0))).toBeLessThanOrEqual(1);
  });

  test("filters open under their button without moving the map", async ({ page, isMobile }) => {
    await page.goto("./?view=map");
    const canvas = page.locator(".memory-map__canvas").first();
    await expect(canvas).toBeVisible();
    const before = await canvas.boundingBox();
    await page.getByRole("button", { name: "Statistics", exact: true }).click();
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await expect(page.getByRole("region", { name: "Statistics", exact: true })).toBeHidden();
    const filters = page.getByRole("region", { name: "Memory Map filters" });
    await expect(filters).toBeVisible();
    expect(await canvas.boundingBox()).toEqual(before);
    // measure where the panel rests after its short fade
    await filters.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    // it opens under its button, right edges aligned (on a phone it spans the stage under the button)
    const panel = await filters.boundingBox();
    const button = await page.getByRole("button", { name: "Filters", exact: true }).boundingBox();
    if (!panel || !button) throw new Error("no layout");
    expect(panel.y).toBeGreaterThanOrEqual(button.y + button.height);
    expect(panel.y - (button.y + button.height)).toBeLessThanOrEqual(8);
    if (isMobile) return;
    expect(Math.abs(panel.x + panel.width - (button.x + button.width))).toBeLessThanOrEqual(2);
  });
});

type Handle = {
  screen: (id: string) => { x: number; y: number } | null;
  count: () => number;
  dim: () => string[];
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

/** The record page shows its neighbourhood map in the «Окрестность» tab of the side panel. */
async function openNeighbourhood(page: Page) {
  const tab = page.getByRole("tab", { name: "Окрестность" });
  // on a narrow screen the panel stands below the record
  await tab.scrollIntoViewIfNeeded();
  await tab.click();
}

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

test("карта памяти: атом открывает карточку, «Открыть» ведёт на запись", async ({ page }) => {
  await page.goto("./?view=map");
  await expect(page.locator(".home__line")).toHaveText("31 запись");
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

test("фильтр «Объекты» приглушает записи и попадает в адрес", async ({ page }) => {
  await page.goto("./?view=map");
  await placedNode(page, E3);
  await page.getByRole("button", { name: "Фильтры", exact: true }).click();
  await page.getByRole("button", { name: "Объекты" }).click();
  await expect(page).toHaveURL(/f=object/);
  const dim = await page.evaluate(() => (window as unknown as { __amemoMap: Handle }).__amemoMap.dim());
  expect(dim).toContain(A3);
  expect(dim).not.toContain(E3);
  await page.getByRole("button", { name: "Фильтры", exact: true }).click();
  await expect(page.getByText("Выделено · Объекты")).toBeVisible();
  await expect(page.locator(".home__line")).toHaveText("31 запись");
});

test("клавиатура: фокус на карте, стрелка выбирает, Enter открывает", async ({ page, isMobile }) => {
  test.skip(isMobile, "клавиатура — на компьютере");
  await page.goto(`./atom/${E3}`);
  await openNeighbourhood(page);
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
  await page.goto(`./atom/${E3}`);
  await openNeighbourhood(page);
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

test("запись: «Окрестность» — вкладка правой панели, карту видно без прокрутки", async ({
  page,
  isMobile,
}) => {
  await page.goto(`./atom/${A3}`);
  const tab = page.getByRole("tab", { name: "Окрестность" });
  // на узком экране панель стоит под записью
  if (isMobile) await tab.scrollIntoViewIfNeeded();
  await tab.click();
  const w = page.getByRole("tabpanel", { name: "Окрестность" });
  const memoryMap = w.getByRole("application", { name: /^Карта памяти\. 8 записей/ });
  if (isMobile) await memoryMap.scrollIntoViewIfNeeded();
  const canvas = memoryMap.locator("canvas").first();
  await expect.poll(async () => (await canvas.boundingBox())?.height ?? 0).toBeGreaterThan(200);
  await expect(canvas).toBeInViewport({ ratio: 0.9 });
  const depth = w.getByRole("radio", { name: "Глубина 1" });
  await depth.click();
  await expect(depth).toBeChecked();
  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth <= innerWidth && root.scrollHeight <= innerHeight;
    }),
  ).toBe(true);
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

test("правая панель: ширина стрелками, свёрнутость и вкладка переживают перезагрузку", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "на узком экране панель стоит под записью, ширина не меняется");
  await page.goto(`./atom/${A3}`);
  const grip = page.getByRole("separator", { name: "Ширина панели", exact: true });
  const before = Number(await grip.getAttribute("aria-valuenow"));
  await grip.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(grip).toHaveAttribute("aria-valuenow", String(before + 24));
  await page.getByRole("tab", { name: "Окрестность" }).click();
  await page.reload();
  await expect(page.getByRole("tab", { name: "Окрестность" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("separator", { name: "Ширина панели", exact: true })).toHaveAttribute(
    "aria-valuenow",
    String(before + 24),
  );
  await page.getByRole("button", { name: "Свернуть панель" }).click();
  await page.reload();
  await expect(page.getByRole("tab", { name: "Окрестность" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Развернуть панель/ }).click();
  await expect(page.getByRole("tab", { name: "Окрестность" })).toBeVisible();
});

test("новая запись загорается атомом", async ({ page }) => {
  await page.goto(`./atom/${E3}`);
  await openNeighbourhood(page);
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
        object: false,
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
  await chooseValue(
    page,
    selectButton(page.getByRole("group", { name: "Фильтры карты памяти" }), "Вид"),
    "parameter",
  );
  await expect(page).toHaveURL(/kind=parameter/);
  await expect.poll(count).toBeLessThan(all);
  const some = await count();
  expect(some).toBeGreaterThan(0);
  await page.goto("./records");
  await page.goto("./?view=map");
  await expect(page).toHaveURL(/kind=parameter/);
  await expect.poll(count).toBe(some);
  await expect(page.getByRole("button", { name: "Фильтры", exact: true })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.getByRole("button", { name: "Сбросить фильтры" }).click();
  await expect.poll(count).toBe(all);
});
