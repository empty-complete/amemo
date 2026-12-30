// The tabs and the way through the pages (src/app/tabs): in the program the window keeps one entry and amemo walks
// its own tabs; a browser walks its own history. Both find the page where it was left.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import views from "../src/mocks/fixtures/records-b.json" with { type: "json" };
import { searchField } from "./find";
import { column, openColumn } from "./frame";
import { MOCK_APP, stillProfile } from "./russian-profile";

const list = (page: Page) => page.getByRole("heading", { name: "Все записи", level: 1 });
const capture = (page: Page) => page.locator("textarea[data-home-input]");
const strip = (page: Page) => page.getByRole("tablist", { name: "Вкладки" });
const tabs = (page: Page) => strip(page).getByRole("tab");
const front = (page: Page) => strip(page).getByRole("tab", { selected: true });
/** A place or a folder of the column. */
const place = (page: Page, name: string) => column(page).getByRole("link", { name: new RegExp(`^${name}`) });

test.describe("the program", () => {
  test.use({ storageState: stillProfile(MOCK_APP) });
  test.skip(({ isMobile }) => isMobile, "the program has a desktop window");
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(() => {
      Object.assign(window, { __TAURI__: { window: { getCurrentWindow: () => ({}) } } });
    });
  });

  test("a narrow desktop window still opens records and folders beside the current tab", async ({ page }) => {
    await page.goto("./#setup-lang=ru");
    await expect(capture(page)).toBeVisible();
    await page.setViewportSize({ width: 660, height: 800 });
    await page.goto("./records");
    const beside = page.getByRole("menuitem", { name: "Открыть в новой вкладке" });
    await page.locator(".record-list .rowgrid__open").first().press("Shift+F10");
    await expect(beside).toBeVisible();
    await page.keyboard.press("Escape");
    await openColumn(page);
    await place(page, "Архив").click({ button: "right" });
    await expect(beside).toHaveText("Открыть в новой вкладке");
    const name = beside.locator(".fmenu__name");
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test("the arrows and Alt+← stay in amemo, a new start opens the last page with its way back", async ({
    page,
    context,
  }) => {
    const bar = page.getByRole("banner");
    await page.goto("./#setup-lang=ru");
    await expect(capture(page)).toBeVisible();
    const before = await page.evaluate(() => window.history.length);
    await place(page, "Все записи").click();
    await expect(list(page)).toBeVisible();
    await page.getByRole("main").locator(".rowgrid a").first().click();
    await expect(page).toHaveURL(/\/atom\//);
    await bar.getByRole("button", { name: "Назад" }).click();
    await expect(list(page)).toBeVisible();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(capture(page)).toBeVisible();
    await bar.getByRole("button", { name: "Вперёд" }).click();
    await expect(list(page)).toBeVisible();
    expect(await page.evaluate(() => window.history.length)).toBe(before);
    await page.reload();
    await expect(list(page)).toBeVisible();

    // the program always starts at the plain address, with the language of the setup
    const again = await context.newPage();
    await again.goto("./#setup-lang=ru");
    await expect(list(again)).toBeVisible();
    await again.getByRole("banner").getByRole("button", { name: "Назад" }).click();
    await expect(capture(again)).toBeVisible();
  });

  test("a press opens here; with Ctrl, the middle button or the menu beside; with Shift too it goes there", async ({
    page,
  }) => {
    await page.goto("./#setup-lang=ru");
    await expect(tabs(page)).toHaveText(["Запись"]);
    await place(page, "Все записи").click();
    await expect(tabs(page)).toHaveText(["Все записи"]);

    await place(page, "Новое").click({ modifiers: ["Control"] });
    await place(page, "Документы").click({ button: "middle" });
    await place(page, "Архив").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Открыть в новой вкладке" }).click();
    await expect(tabs(page)).toHaveText(["Все записи", "Новое", "Документы", "Архив"]);
    await expect(page.getByText("Открыто во вкладке: Архив")).toBeAttached();
    // this page stays, and what a tab shows already is not opened twice
    await expect(front(page)).toHaveText("Все записи");
    await expect(list(page)).toBeVisible();
    await place(page, "Новое").click({ modifiers: ["Control"] });
    await expect(page.getByText("Уже открыто во вкладке: Новое")).toBeAttached();
    await expect(tabs(page)).toHaveCount(4);

    // a row of the list is a link like any other
    await page
      .getByRole("main")
      .locator(".rowgrid a")
      .first()
      .click({ modifiers: ["Control", "Shift"] });
    await expect(page).toHaveURL(/\/atom\//);
    await expect(tabs(page)).toHaveCount(5);
    await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");

    // «+» asks what to open, and it comes in front: here the page of all results
    await page.getByRole("banner").getByRole("button", { name: "Новая вкладка" }).click();
    await expect(searchField(page)).toBeFocused();
    await searchField(page).fill("погрешность");
    await searchField(page).press("Shift+Enter");
    await expect(front(page)).toHaveText("погрешность");
    await expect(tabs(page)).toHaveCount(6);
  });

  test("a closed tab gives way to the one seen before it and comes back to its place", async ({ page }) => {
    await page.goto("./#setup-lang=ru");
    await place(page, "Все записи").click();
    for (const name of ["Новое", "Документы"]) await place(page, name).click({ modifiers: ["Control"] });
    await page.keyboard.press("Control+3");
    await page.keyboard.press("Control+Shift+Tab");
    await expect(front(page)).toHaveText("Новое");

    await front(page).locator(".ftab__x").click();
    await expect(tabs(page)).toHaveText(["Все записи", "Документы"]);
    await expect(front(page)).toHaveText("Документы");
    await page.keyboard.press("Control+Shift+T");
    await expect(tabs(page)).toHaveText(["Все записи", "Новое", "Документы"]);
    await expect(front(page)).toHaveText("Новое");

    await tabs(page).nth(2).click({ button: "middle" });
    await expect(tabs(page)).toHaveText(["Все записи", "Новое"]);
    // by the key the focus stays in the strip
    await front(page).press("Delete");
    await expect(tabs(page)).toHaveText(["Все записи"]);
    await expect(front(page)).toBeFocused();
    // the last page gives way to «Запись», and that one stays
    await page.keyboard.press("Control+w");
    await expect(tabs(page)).toHaveText(["Запись"]);
    await expect(capture(page)).toBeVisible();
    await page.keyboard.press("Control+w");
    await expect(tabs(page)).toHaveText(["Запись"]);
    await expect(front(page).locator(".ftab__x")).toHaveCount(0);
  });

  test("thirty tabs with long names: the open one is in view, a new start brings them all back", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (localStorage.getItem("amemo.tabs")) return;
      const tabs = Array.from({ length: 30 }, (_, i) => ({
        id: `t${i}`,
        entries: [
          { href: `/ui/search?q=word${i}`, state: { __TSR_key: `k${i}`, __TSR_index: 0 }, slot: `k${i}` },
        ],
        index: 0,
        name: `Очень длинное название записи о мачте и о ветре, номер ${i}`,
        mark: "text",
        seen: i === 14 ? 1 : 0,
      }));
      const people = [{ owner: "", tabs, front: "t14", closed: [] }];
      localStorage.setItem("amemo.tabs", JSON.stringify({ v: 1, people }));
    });
    const asked = new Set<string | null>();
    page.on("request", (request) => {
      const { pathname, searchParams } = new URL(request.url());
      if (pathname === "/api/v1/search") asked.add(searchParams.get("q"));
    });
    const bar = page.getByRole("banner");
    /** The open tab lies in the strip whole, and the window keeps its empty place to be dragged by. */
    const fits = async () => {
      const strip = await bar.locator(".strip").boundingBox();
      const open = await front(page).boundingBox();
      const all = await bar.getByRole("button", { name: "Вкладки", exact: true }).boundingBox();
      const window = await bar.getByRole("button", { name: "Свернуть", exact: true }).boundingBox();
      if (!strip || !open || !all || !window) throw new Error("a part of the head has no box");
      expect(open.x).toBeGreaterThanOrEqual(strip.x);
      expect(open.x + open.width).toBeLessThanOrEqual(strip.x + strip.width);
      // its short name is seen whole; a long one keeps 176 px (widths.test.ts)
      const cut = await front(page)
        .locator("[data-name]")
        .evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(cut).toBeLessThanOrEqual(0);
      expect(window.x - (all.x + all.width)).toBeGreaterThanOrEqual(95);
      const edge = await bar.locator(".winctl").evaluate((e) => innerWidth - e.getBoundingClientRect().right);
      expect(Math.abs(edge)).toBeLessThan(1);
    };
    await page.goto("./#setup-lang=ru");
    await expect(tabs(page)).toHaveCount(30);
    // the open page says its own name, the others keep the last known one and ask nothing
    await expect(front(page)).toHaveText("word14");
    await fits();
    expect([...asked]).toEqual(["word14"]);

    await bar.getByRole("button", { name: "Вкладки", exact: true }).click();
    const rows = page.getByRole("menuitemradio");
    await expect(rows).toHaveCount(30);
    await rows.last().click();
    await expect(front(page)).toHaveText("word29");
    await fits();
    await page.reload();
    await expect(tabs(page)).toHaveCount(30);
    await expect(front(page)).toHaveText("word29");
    await fits();

    // a narrower window has one button for all of them
    await page.setViewportSize({ width: 900, height: 700 });
    await expect(tabs(page)).toHaveCount(0);
    const one = bar.getByRole("button", { name: "word29, вкладок: 30", exact: true });
    await one.press("ArrowDown");
    await expect(rows.last()).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(rows).toHaveCount(29);
    await expect(rows.last()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(bar.locator(".bar__one")).toBeFocused();
    // zoomed in to the width of a phone it is only a number
    await page.setViewportSize({ width: 640, height: 700 });
    await expect(bar.locator(".bar__one")).toHaveText("29");
    await bar.locator(".bar__one").press("ArrowDown");
    const current = page.getByRole("menuitemradio", { checked: true });
    await expect(current).toBeFocused();
    await expect(current.locator(".fmenu__tick")).toBeVisible();
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe: the head with its tabs and its menu, ${theme}`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem("amemo.theme", t), theme);
      await page.goto("./#setup-lang=ru");
      await place(page, "Все записи").click();
      await place(page, "Новое").click({ modifiers: ["Control"] });
      await expect(tabs(page)).toHaveCount(2);
      await expect(page.getByRole("main").locator(".rowgrid a").first()).toBeVisible();
      const bad = async () => {
        const { violations } = await new AxeBuilder({ page }).analyze();
        const heavy = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        return heavy.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
      };
      expect(await bad()).toEqual([]);
      await page.keyboard.press("F10");
      await expect(page.getByRole("menu", { name: "Меню" })).toBeVisible();
      expect(await bad()).toEqual([]);
    });
  }
});

test("a browser opens tabs of its own: amemo draws none", async ({ page, context, isMobile }) => {
  test.skip(isMobile, "a wide window");
  await page.goto("./records");
  const nav = await openColumn(page);
  const news = nav.getByRole("link", { name: /^Новое/ });
  for (const press of [
    () => news.click({ modifiers: ["Control"] }),
    async () => {
      await nav.getByRole("link", { name: /^Архив/ }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Открыть в новой вкладке" }).click();
    },
  ]) {
    const [beside] = await Promise.all([context.waitForEvent("page"), press()]);
    await expect(beside).toHaveURL(/\/(news|records\?folder=)/);
    await beside.close();
  }
  await expect(list(page)).toBeVisible();
  const bar = page.getByRole("banner");
  await expect(bar.getByRole("tablist")).toHaveCount(0);
  for (const name of ["Назад", "Вперёд", "Новая вкладка", "Закрыть"])
    await expect(bar.getByRole("button", { name, exact: true })).toHaveCount(0);
});

test("a page begins at its top and is found again where it was left", async ({ page, isMobile }) => {
  await page.setViewportSize({ width: isMobile ? 412 : 1280, height: 500 });
  await page.goto("./records");
  // a phone scrolls the page itself, a wide window its pane
  const top = () =>
    page.evaluate(() => Math.max(document.body.scrollTop, document.getElementById("main")?.scrollTop ?? 0));
  // the last row whose record the sample holds in full
  const rows = page.getByRole("main").locator(".rowgrid a");
  await expect(rows.first()).toBeVisible();
  const hrefs = await rows.evaluateAll((all) =>
    all.map((a) => decodeURIComponent(a.getAttribute("href") ?? "")),
  );
  const full = Object.keys(views);
  await rows.nth(hrefs.findLastIndex((href) => full.some((ref) => href.includes(ref)))).focus();
  const left = await top();
  expect(left).toBeGreaterThan(100);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/atom\//);
  await expect(page.getByRole("main").getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect.poll(top).toBe(0);
  await page.goBack();
  await expect(list(page)).toBeVisible();
  await expect.poll(top).toBeCloseTo(left, 0);
  await expect(page.locator(".record-list__return")).toBeFocused();
});
