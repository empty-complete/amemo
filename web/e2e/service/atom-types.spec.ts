import { expect, test } from "@playwright/test";
import { activateSampleLibrary } from "./sample-crystal";

test("Settings lists atom kinds in place and a row opens its exact ordinary list by keyboard", async ({
  page,
}, testInfo) => {
  await page.goto("./");
  await page
    .getByRole("navigation", { name: "Разделы" })
    .getByRole("button", { name: /Профиль$/ })
    .click();
  const settings = page.getByRole("dialog", { name: "Настройки" });
  await settings.getByRole("button", { name: "Виды записей", exact: true }).press("Enter");
  await expect(settings.getByRole("button", { name: "Открыть таблицу" })).toHaveCount(0);
  const kinds = settings.getByRole("region", { name: "Виды записей" });
  const row = kinds.getByRole("link", { name: /^Вопрос/ });
  const search = new URL(await row.evaluate((el) => (el as HTMLAnchorElement).href)).search;
  const count = (await (await page.request.get(`/api/v1/records${search}`)).json()).total;
  await expect(row).toContainText(String(count));
  await page.screenshot({ path: testInfo.outputPath("ru-settings-kinds.png") });
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(settings).toHaveCount(0);
  await expect(page).toHaveURL(/\/records\?/);
  expect(new URL(page.url()).searchParams.get("target")).toBe("atom");
  // the chosen kind stands as a chip beside the «Фильтры» pill
  await expect(page.locator("main .recfilters .uifilter__chip")).toHaveText(/Вопрос/);
  await expect(page.locator("main .page-head .count")).toHaveText(new RegExp(`^${count} `));

  // the full table stays at /kinds: tiles after «Настроить шаблоны» in tab order
  await page.goto("./kinds");
  const catalogue = page.getByRole("region", { name: "Виды записей" });
  await expect(catalogue.getByRole("link", { name: /Вопрос/ })).toContainText(/Открытый вопрос/);
  await page.getByRole("link", { name: "Настроить шаблоны" }).focus();
  await page.keyboard.press("Tab");
  await expect(catalogue.locator("ul a").first()).toBeFocused();
});

test("the English catalogue on a narrow screen: and every tile agrees with its public list", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("amemo.locale", "en");
    localStorage.setItem("amemo.theme", "dark");
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");
  // A published type with its own bilingual definition and no records in the sample vault.
  const path = "/api/v1/packs/mine/templates/field_reading";
  await page.evaluate(() => fetch("/api/v1/session"));
  const created = await page.request.put(path, {
    data: {
      target: "atom",
      family: "source",
      label: { en: "Field reading", ru: "Полевой замер" },
      description: { en: "A measurement taken on site.", ru: "Измерение на месте." },
      body: "wanted",
      form: [],
      widgets: [],
    },
  });
  expect(created.ok()).toBe(true);
  const home = await activateSampleLibrary(page);
  // the catalogue left the column for Settings; its full table stays at /kinds
  await page.goto("./kinds");
  const region = page.getByRole("region", { name: "Record types" });
  const vocab = (await (await page.request.get("/api/v1/vocab/kind")).json()) as { code: string }[];
  const tiles = region.locator("ul a");
  await expect(tiles).toHaveCount(vocab.length);
  const links = await tiles.evaluateAll((elements) =>
    elements.map((el) => ({
      href: (el as HTMLAnchorElement).href,
      text: el.textContent,
    })),
  );
  expect(links.map((l) => new URL(l.href).searchParams.get("kind")).sort()).toEqual(
    vocab.map((v) => v.code).sort(),
  );
  for (const link of links) {
    const { search } = new URL(link.href);
    expect(new URLSearchParams(search).get("crystal")).toBe(home);
    const list = await (await page.request.get(`/api/v1/records${search}`)).json();
    expect(link.text).toMatch(new RegExp(`(?:^|\\D)${list.total} records?$`));
    expect(
      list.items.every(
        (r: { target: string; kind_or_class: string }) =>
          r.target === "atom" && r.kind_or_class === new URL(link.href).searchParams.get("kind"),
      ),
    ).toBe(true);
  }
  const custom = region.getByRole("link", { name: /Field reading/ });
  await expect(custom).toContainText("A measurement taken on site.");
  await expect(custom).toContainText("0 records");
  await expect(region.getByRole("link", { name: /Question/ })).toContainText("An open question");
  await expect(region.getByRole("link", { name: /Term/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("en-dark-narrow.png") });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: testInfo.outputPath("en-dark-desktop.png") });
  await custom.press("Enter");
  await expect(page.getByRole("main").getByRole("heading", { name: "Field reading" })).toBeVisible();
  await expect(page.locator("main .page-head .count")).toHaveText("0 records");
  await expect(page.getByText("Nothing matches these filters.")).toBeVisible();
  expect((await page.request.delete(path)).ok()).toBe(true);
  await activateSampleLibrary(page);
});

test("the command palette opens record types and the full editor opens «Мои виды» in Settings", async ({
  page,
}) => {
  await page.goto("./new?kind=question");
  const kind = page.getByRole("button", { name: /Вид: вопрос/i });
  await kind.click();
  await page.getByRole("button", { name: "Настроить виды", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Настройки" });
  await expect(settings.getByRole("region", { name: "Мои виды" })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Виды записей" }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await expect(kind).toBeVisible();
  await page.keyboard.press("Control+k");
  const search = page.getByRole("search").getByRole("combobox");
  await expect(search).toBeFocused();
  await search.pressSequentially("Виды записей");
  await search.press("ArrowDown");
  await page.getByRole("option", { name: /Виды записей/ }).click();
  await expect(page.getByRole("heading", { name: "Виды записей", level: 1 })).toBeVisible();
  await page.keyboard.press("Control+n");
  const capture = page.getByRole("dialog");
  await expect(capture.getByRole("textbox")).toBeFocused();
  await expect(capture.getByRole("combobox")).toHaveCount(0);
  await expect(capture.getByRole("button", { name: /Вид:/ })).toHaveCount(0);
});
