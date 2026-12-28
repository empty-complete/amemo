import { expect, test } from "@playwright/test";
import { closeSettings, openPlace } from "./settings";

for (const ui of [
  {
    locale: "ru",
    auto: "Обновлять автоматически",
    available: "Есть 0.1.0a2",
    install: "Обновить",
    said: "Обновление 0.1.0a2 установлено, перезапустите amemo",
    installed: "0.1.0a2 установлена, служба перезапустится сама",
  },
  {
    locale: "en",
    auto: "Update automatically",
    available: "0.1.0a2 is available",
    install: "Update",
    said: "Update 0.1.0a2 installed, restart amemo",
    installed: "0.1.0a2 is installed; the service restarts by itself",
  },
]) {
  test(`Settings and the status bar show the new version in ${ui.locale}`, async ({ page, isMobile }) => {
    await page.addInitScript((locale) => localStorage.setItem("amemo.locale", locale), ui.locale);
    const place = await openPlace(page, "updates");
    // the person came for the version: its row is in view, not the top of the place
    await expect(place.getByText("0.1.0a1", { exact: true })).toBeInViewport();
    await expect(place.getByRole("switch", { name: ui.auto })).toBeChecked();
    await expect(place.getByRole("link", { name: ui.available })).toBeVisible();
    await place.getByRole("button", { name: ui.install, exact: true }).click();
    // the service's English message is shown translated, not raw
    await expect(place.getByText(ui.installed, { exact: true })).toBeVisible();
    await closeSettings(page);
    if (!isMobile) {
      await page.getByRole("contentinfo").getByRole("button", { name: ui.said, exact: true }).click();
      await expect(place.getByText(ui.installed, { exact: true })).toBeInViewport();
    }
  });
}
