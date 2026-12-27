import { expect, test } from "@playwright/test";

const labels = {
  ru: {
    title: "О кристалле",
    menu: "Меню",
    scope: "Весь кристалл",
    details: "Служебные сведения",
    packs: "Пакеты",
    profile: /Профиль$/,
    storage: "Кристаллы",
    main: "основной",
  },
  en: {
    title: "About this crystal",
    menu: "Menu",
    scope: "Entire crystal",
    details: "Technical details",
    packs: "Packs",
    profile: /Profile$/,
    storage: "Crystals",
    main: "main",
  },
};

for (const locale of ["ru", "en"] as const) {
  const copy = labels[locale];
  test(`crystals in settings, vault composition via the command palette in ${locale}`, async ({
    page,
    isMobile,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("./");
    if (isMobile) await page.getByRole("button", { name: copy.menu, exact: true }).click();
    // Settings → Crystals lists the crystals; the composition of the vault is on its own page
    await page.getByRole("button", { name: copy.profile }).click();
    const settings = page.getByRole("dialog");
    await settings.getByRole("button", { name: copy.storage, exact: true }).click();
    const crystals = settings.getByRole("region", { name: copy.storage });
    await expect(crystals.getByRole("list", { name: copy.storage })).toContainText(copy.main, {
      ignoreCase: true,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      await page.evaluate(() => innerWidth),
    );
    // the line «О кристалле» under the crystals opens the page and closes the settings
    await crystals.getByRole("link", { name: copy.title, exact: true }).click();
    await expect(page).toHaveURL(/\/base/);
    await expect(page.getByRole("main").getByRole("heading", { name: copy.title })).toBeVisible();
    await expect(settings).toHaveCount(0);
    await page.goto("./records");
    const search = page.getByRole("search").getByRole("combobox");
    await search.fill(copy.title);
    await search.press("ArrowDown");
    await page.getByRole("option", { name: copy.title, exact: true }).click();
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: copy.title })).toBeVisible();
    await expect(main.getByText(copy.scope, { exact: true })).toBeVisible();
    await expect(main.getByText("Метеоплощадка (образец)", { exact: true })).toBeVisible();
    const metricNames =
      locale === "ru"
        ? ["Записи", "Источники", "Связи между записями"]
        : ["Records", "Sources", "Links between records"];
    for (const [i, name] of metricNames.entries()) {
      await expect(main.getByRole("term").nth(i)).toContainText(name);
    }
    await main.getByRole("button", { name: copy.details, exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(main.getByRole("term").filter({ hasText: copy.packs })).toBeVisible();
    await expect(main.getByRole("definition").filter({ hasText: "meteo" })).toBeVisible();
  });
}
