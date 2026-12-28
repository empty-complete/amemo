import { expect, type Page, test } from "@playwright/test";
import { openSearch } from "../find";
import { openPlace } from "../settings";

type Kind = { code: string; start?: { ru?: string } };
const kindsOf = async (page: Page, view = "") =>
  (await (await page.request.get(`/api/v1/templates?target=atom${view}`)).json()) as Kind[];

test("the settings list the kinds by name; a kind opens in place, its number leads to its records", async ({
  page,
}, testInfo) => {
  const atoms = await openPlace(page, "atoms");
  const settings = page.getByRole("dialog", { name: "Настройки" });
  await atoms.getByRole("button", { name: /^Виды записей/ }).press("Enter");
  const list = settings.getByRole("list", { name: "Виды записей", exact: true });
  await expect(list.getByRole("button")).toHaveCount((await kindsOf(page, "&view=library")).length);
  const names = await list.getByRole("button").allTextContents();
  expect(names).toEqual([...names].sort(new Intl.Collator("ru").compare));
  expect(names).toContain("Заметка");
  await page.screenshot({ path: testInfo.outputPath("ru-settings-kinds.png") });

  // by the keyboard into the page of a kind and back to its row
  const row = list.getByRole("button", { name: "Вопрос", exact: true });
  await row.press("Enter");
  const kind = settings.getByRole("region", { name: "Вопрос", exact: true });
  await expect(kind.getByRole("textbox", { name: "Текст новой записи" })).toBeVisible();
  // a kind out of the box keeps its name
  await expect(kind.getByRole("textbox", { name: "Название", exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("ru-settings-kind.png") });
  await kind.getByRole("button", { name: "Виды записей", exact: true }).press("Enter");
  await expect(row).toBeFocused();

  await row.press("Enter");
  const number = kind.getByRole("link", { name: /^\d+ запис/ });
  const count = Number.parseInt(await number.innerText(), 10);
  await number.press("Enter");
  await expect(settings).toHaveCount(0);
  await expect(page).toHaveURL(/\/records\?/);
  expect(new URL(page.url()).searchParams.get("target")).toBe("atom");
  // the chosen kind stands as a chip beside the «Фильтры» pill
  await expect(page.locator("main .record-filter__edit").filter({ hasText: /Вопрос/ })).toBeVisible();
  await expect(page.locator("main .page-head .count")).toHaveText(new RegExp(`^${count} `));
});

test("a text typed on the page of a kind is in the service once its field is left", async ({ page }) => {
  const place = await openPlace(page, "atoms/kinds/lesson");
  const text = place.getByRole("textbox", { name: "Текст новой записи" });
  const leave = async () => {
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().endsWith("/api/v1/templates/lesson/page"),
    );
    await text.blur();
    expect((await saved).ok()).toBe(true);
    return (await kindsOf(page)).find((x) => x.code === "lesson")?.start;
  };
  await text.fill("Что сделали:");
  expect(await leave()).toEqual({ ru: "Что сделали:" });
  // the sample stays as it was
  await text.fill("");
  expect(await leave()).toBeUndefined();
});

test("the English list and page of a kind on a narrow screen: they fit, the kind is deleted", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("amemo.locale", "en");
    localStorage.setItem("amemo.theme", "dark");
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");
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
  const place = await openPlace(page, "kinds");
  const row = place.getByRole("button", { name: "Field reading", exact: true });
  await expect(row).toBeVisible();
  await expect(place.getByRole("button", { name: "Question", exact: true })).toBeVisible();
  const fits = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await fits();
  await page.screenshot({ path: testInfo.outputPath("en-dark-narrow-kinds.png") });
  await row.click();
  await expect(place.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Field reading");
  await expect(place.getByRole("textbox", { name: "Text of a new record" })).toBeVisible();
  await fits();
  await page.screenshot({ path: testInfo.outputPath("en-dark-narrow-kind.png") });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: testInfo.outputPath("en-dark-desktop-kind.png") });

  await place.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const question = page.getByRole("alertdialog", { name: "Delete the kind “Field reading”?" });
  await question.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(place.getByRole("button", { name: "Question", exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);
  expect((await kindsOf(page)).some((x) => x.code === "field_reading")).toBe(false);
});

test("the full editor opens the page of its kind, the search and an old address open the list", async ({
  page,
}) => {
  await page.goto("./new?kind=question");
  const kind = page.getByRole("button", { name: /Вид: вопрос/i });
  await kind.click();
  await page.getByRole("button", { name: "Настроить виды", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Настройки" });
  await expect(settings.getByRole("region", { name: "Вопрос", exact: true })).toBeVisible();
  // the way back over the page leads to the list; Escape takes it page by page, then closes the window
  await expect(settings.getByRole("button", { name: "Виды записей", exact: true })).toBeVisible();
  const list = settings.getByRole("region", { name: "Виды записей", exact: true });
  const leave = async () => {
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings.getByRole("region", { name: "Атомы", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
  };
  await page.keyboard.press("Escape");
  await leave();
  await expect(kind).toBeVisible();
  await (await openSearch(page)).fill("Виды записей");
  await page.getByRole("option", { name: "Виды записей", exact: true }).click();
  await expect(list).toBeVisible();
  await page.goto("./kinds");
  await leave();
  // on the first page the key leads into its own field, elsewhere it opens the small window
  await page.goto("./records");
  await expect(page.getByRole("heading", { name: "Все записи", level: 1 })).toBeVisible();
  await page.keyboard.press("Control+n");
  const capture = page.getByRole("dialog");
  await expect(capture.getByRole("textbox")).toBeFocused();
  await expect(capture.getByRole("combobox")).toHaveCount(0);
  await expect(capture.getByRole("button", { name: /Вид:/ })).toHaveCount(0);
});
