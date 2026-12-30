import { expect, test } from "@playwright/test";
import { openSearch } from "./find";
import { openColumn } from "./frame";

const labels = {
  ru: {
    base: "База",
    details: "Служебные сведения",
    packs: "Набор видов",
    profile: /Профиль$/,
    storage: "Кристаллы",
    main: "Основной",
  },
  en: {
    base: "Base",
    details: "Service details",
    packs: "Set of kinds",
    profile: /Profile$/,
    storage: "Crystals",
    main: "Main",
  },
};

for (const locale of ["ru", "en"] as const) {
  const copy = labels[locale];
  test(`crystals in settings, vault composition via the search in ${locale}`, async ({ page, isMobile }) => {
    await page.addInitScript((lang) => {
      localStorage.setItem("amemo.locale", lang);
      // Only a local person's app requests default crystal names in the chosen language.
      if (!sessionStorage.getItem("amemo.mock.db"))
        sessionStorage.setItem("amemo.mock.db", JSON.stringify({ session: { local: true } }));
    }, locale);
    if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("./");
    await openColumn(page);
    // Settings → Crystals → Service details.
    await page.getByRole("button", { name: copy.profile }).click();
    const settings = page.getByRole("dialog");
    await settings.getByRole("button", { name: copy.storage, exact: true }).click();
    const crystals = settings.getByRole("region", { name: copy.storage });
    const list = crystals.getByRole("list", { name: copy.storage });
    const crystal = list.getByRole("button", { name: copy.main, exact: true });
    await expect(crystal).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      await page.evaluate(() => innerWidth),
    );
    await crystals.getByRole("button", { name: copy.details, exact: true }).click();
    await expect(settings.getByRole("heading", { name: copy.details })).toBeVisible();
    await page.goto("./records");
    const reading = page.url();
    await (await openSearch(page)).fill(copy.details);
    await page.getByRole("option", { name: copy.details, exact: true }).click();
    const main = page.locator(".setwin");
    await expect(main.getByRole("heading", { name: copy.details })).toBeVisible();
    await expect(page).toHaveURL(reading);
    const base = main.getByRole("group", { name: copy.base, exact: true });
    await expect(base.getByText(locale === "ru" ? "Записей" : "Records", { exact: true })).toBeVisible();
    await expect(base.getByRole("button")).toHaveCount(1);
    await expect(main.getByText(copy.packs, { exact: true })).toBeVisible();
    await expect(main.locator(".setvalue").filter({ hasText: "meteo" })).toBeVisible();
  });
}
