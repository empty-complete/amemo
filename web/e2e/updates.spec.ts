import { expect, test } from "@playwright/test";

for (const ui of [
  {
    locale: "ru",
    title: "Версия и обновления",
    auto: "Обновляться автоматически",
    available: "Доступна 0.1.0a2",
    install: "Обновить сейчас",
    ready: "Обновление установлено",
    installed: "Версия 0.1.0a2 установлена, служба перезапустится, когда освободится",
  },
  {
    locale: "en",
    title: "Version and updates",
    auto: "Update automatically",
    available: "0.1.0a2 is available",
    install: "Update now",
    ready: "Update installed",
    installed: "Version 0.1.0a2 is installed, the service will restart when idle",
  },
]) {
  test(`Settings and badge show the installed update in ${ui.locale}`, async ({ page, isMobile }) => {
    await page.addInitScript((locale) => localStorage.setItem("amemo.locale", locale), ui.locale);
    await page.goto("./settings");
    const section = page.getByRole("region", { name: ui.title });
    await expect(section.getByText("amemo 0.1.0a1")).toBeVisible();
    await expect(section.getByRole("switch", { name: ui.auto })).toBeChecked();
    await expect(section.getByRole("link", { name: ui.available })).toBeVisible();
    await section.getByRole("button", { name: ui.install }).click();
    await expect(section.getByRole("status")).toHaveText(ui.ready);
    // the service's English message is shown translated, not raw
    await expect(section.getByText(ui.installed)).toBeVisible();
    if (!isMobile) {
      const badge = page.getByRole("link", { name: ui.ready });
      await expect(badge).toBeVisible();
      await expect(badge).toHaveAttribute("href", /\/settings$/);
    }
  });
}
