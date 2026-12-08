import { expect, test } from "@playwright/test";

const labels = {
  ru: { title: "О хранилище", menu: "Меню", scope: "Всё хранилище", details: "Служебные сведения" },
  en: { title: "About this vault", menu: "Menu", scope: "Entire vault", details: "Technical details" },
};

for (const locale of ["ru", "en"] as const) {
  const copy = labels[locale];
  test(`vault composition via menu and command palette in ${locale}`, async ({ page, isMobile }) => {
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("./");
    if (isMobile) await page.getByRole("button", { name: copy.menu, exact: true }).click();
    await page.getByRole("link", { name: copy.title, exact: true }).click();
    await expect(page).toHaveURL(/\/base$/);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: copy.title, level: 1 })).toBeVisible();
    await expect(main.getByText(copy.scope, { exact: true })).toBeVisible();
    await expect(main.getByText("Метеоплощадка (образец)", { exact: true })).toBeVisible();
    const metricNames =
      locale === "ru"
        ? ["Атомы", "Объекты", "Источники", "Связи между записями"]
        : ["Atoms", "Objects", "Sources", "Links between records"];
    for (const [i, name] of metricNames.entries()) {
      await expect(main.getByRole("term").nth(i)).toContainText(name);
    }
    await expect(main.getByRole("definition")).toHaveCount(4);
    await expect(main.getByRole("link")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      await page.evaluate(() => innerWidth),
    );
    await main.getByText(copy.details, { exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(main.getByRole("table", { name: locale === "ru" ? "Пакеты" : "Packs" })).toContainText(
      "meteo",
    );
    expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.goto("./records");
    const search = page.getByRole("search").getByRole("combobox");
    await search.fill(copy.title);
    await search.press("ArrowDown");
    await page.getByRole("option", { name: copy.title, exact: true }).click();
    await expect(main.getByRole("heading", { name: copy.title })).toBeVisible();
  });
}
