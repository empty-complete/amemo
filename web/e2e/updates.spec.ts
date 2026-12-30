import { expect, test } from "@playwright/test";
import { closeSettings, openPlace } from "./settings";

for (const ui of [
  {
    locale: "ru",
    auto: "Обновлять автоматически",
    available: "Есть 0.1.0a2",
    install: "Обновить",
    offer: "Обновить до 0.1.0a2",
    installed: "amemo перезапустится",
    restart: "Перезапустить",
  },
  {
    locale: "en",
    auto: "Update by itself",
    available: "0.1.0a2 is out",
    install: "Update",
    offer: "Update to 0.1.0a2",
    installed: "amemo will restart",
    restart: "Restart",
  },
]) {
  test(`Settings show the installed update and the offer leaves in ${ui.locale}`, async ({ page }) => {
    await page.addInitScript((locale) => localStorage.setItem("amemo.locale", locale), ui.locale);
    const place = await openPlace(page, "updates");
    // the person came for the version: its row is in view, not the top of the place
    await expect(place.getByRole("link", { name: ui.available })).toBeInViewport();
    await expect(place.getByRole("switch", { name: ui.auto })).toBeChecked();
    await place.getByRole("button", { name: ui.install, exact: true }).click();
    // the service's English message is shown translated, not raw
    await expect(place.getByText(ui.installed, { exact: true })).toBeVisible();
    await place.getByRole("button", { name: ui.restart, exact: true }).click();
    await expect(place.getByText("0.1.0a2", { exact: true })).toBeVisible();
    await closeSettings(page);
    await expect(page.getByRole("button", { name: ui.offer, exact: true })).toHaveCount(0);
  });
}
