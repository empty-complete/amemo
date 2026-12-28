import { expect, test } from "@playwright/test";

const labels = {
  en: {
    select: "Select node",
    ask: "Ask Catalyst",
    context: "Message context",
    remove: "Remove",
  },
  ru: {
    select: "Выбрать узел",
    ask: "Спросить Каталиста",
    context: "Контекст сообщения",
    remove: "Убрать",
  },
};
for (const language of ["en", "ru"] as const) {
  test(`two versioned sources remain accessible by keyboard in ${language}`, async ({ page }) => {
    const names = labels[language];
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), language);
    await page.goto("./?view=map&kind=parameter");
    const map = page.getByRole("application");
    await expect(map.locator("canvas").first()).toBeVisible();
    await map.press("ArrowRight");
    await map.getByRole("button", { name: names.select }).press("Enter");
    await map.getByRole("button", { name: new RegExp(names.ask) }).press("Enter");
    const chat = page.locator("#agent-chat-panel");
    const chips = chat.getByRole("region", { name: names.context });
    const first = await chips.locator("li").first().innerText();
    // Remove only the links; the record stays.
    await chips.getByRole("button", { name: names.remove }).last().press("Enter");
    const field = chat.getByRole("textbox").last();
    await field.fill("/open [[");
    const choices = chat.locator("button.chat-chip");
    await expect(choices.first()).toBeVisible();
    const options = await choices.allTextContents();
    // the chips and the mention list show titles, never ids
    expect(first).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    const different = options.find((t) => !first.includes(t));
    if (!different) throw Error("A second source is required");
    await chat.getByRole("button", { name: different }).press("Enter");
    // two whole records are two titles, without their texts
    await expect(chips.locator("li")).toHaveCount(2);
    await expect(chips.locator("q")).toHaveCount(0);
    await field.press("Control+Enter");
    const sources = chat.locator('a[href*="revision="]');
    await expect(sources).toHaveCount(2);
    const href = await sources.first().getAttribute("href");
    await sources.first().press("Enter");
    await expect(page).toHaveURL((url) => url.href.includes(href ?? "revision="));
    await page.goBack();
    await expect(sources).toHaveCount(2);
    // what went along with the question does not wait for the next one
    await expect(chips).toHaveCount(0);
  });
}
