import { expect, test } from "@playwright/test";

const labels = {
  ru: {
    title: "О кристалле",
    menu: "Меню",
    scope: "Весь кристалл",
    details: "Служебные сведения",
    profile: /Профиль$/,
    storage: "Кристалл",
  },
  en: {
    title: "About this crystal",
    menu: "Menu",
    scope: "Entire crystal",
    details: "Technical details",
    profile: /Profile$/,
    storage: "Crystal",
  },
};

for (const locale of ["ru", "en"] as const) {
  const copy = labels[locale];
  test(`vault composition via menu and command palette in ${locale}`, async ({ page, isMobile }) => {
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("./");
    if (isMobile) await page.getByRole("button", { name: copy.menu, exact: true }).click();
    // the vault lives in Settings → Storage, no longer in the column
    await page.getByRole("button", { name: copy.profile }).click();
    const settings = page.getByRole("dialog");
    await settings.getByRole("button", { name: copy.storage, exact: true }).click();
    const main = settings.getByRole("region", { name: copy.storage });
    await expect(main.getByText(copy.scope, { exact: true })).toBeVisible();
    await expect(main.getByText("Метеоплощадка (образец)", { exact: true })).toBeVisible();
    const metricNames =
      locale === "ru"
        ? ["Атомы", "Источники", "Связи между записями"]
        : ["Atoms", "Sources", "Links between records"];
    for (const [i, name] of metricNames.entries()) {
      await expect(main.getByRole("term").nth(i)).toContainText(name);
    }
    await expect(main.getByRole("definition")).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      await page.evaluate(() => innerWidth),
    );
    const body = settings.locator(".setview__body");
    const left = () => main.evaluate((el) => el.getBoundingClientRect().left);
    const before = await left();
    await main.getByText(copy.details, { exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(main.getByRole("table", { name: locale === "ru" ? "Пакеты" : "Packs" })).toContainText(
      "meteo",
    );
    // the scrollbar gutter is reserved: the section does not move when the details make it scroll
    expect(await left()).toBe(before);
    expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await page.goto("./records");
    const search = page.getByRole("search").getByRole("combobox");
    await search.fill(copy.title);
    await search.press("ArrowDown");
    await page.getByRole("option", { name: copy.title, exact: true }).click();
    await expect(page.getByRole("main").getByRole("heading", { name: copy.title })).toBeVisible();
  });
}
