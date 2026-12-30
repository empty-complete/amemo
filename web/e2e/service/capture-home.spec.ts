import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { columnButton } from "../frame";

test("the first screen saves a thought, opens its record and keeps the map shortcut", async ({ page }) => {
  await page.goto("./");
  const field = page.locator("textarea[data-home-input]");
  await expect(field).toBeFocused();
  await expect(page.getByRole("application")).toHaveCount(0);
  const text = "Сохранить первую мысль\nи её продолжение cafe\u0301";
  const save = page.getByRole("button", { name: "Запомнить", exact: true });
  await expect(save).toHaveAttribute("aria-disabled", "true");
  await field.fill(text);
  await expect(save).toBeEnabled();
  await expect(save).toHaveText("");
  await page.reload();
  await expect(field).toHaveValue(text);
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/submit") && r.request().method() === "POST",
  );
  await field.press("Control+Enter");
  const created = await (await response).json();
  const link = page.locator(".capture-receipt a");
  await expect(link).toHaveAttribute("href", new RegExp(encodeURIComponent(created.records[0].ref)));
  await expect(link).toHaveText("Сохранить первую мысль");
  const undo = page.locator(".capture-receipt button");
  await expect(undo).toHaveText("Отменить");
  await expect(undo).toHaveCount(0, { timeout: 12_000 });
  await expect(link).toBeVisible();
  await expect(field).toHaveValue("");
  await link.click();
  await expect(page).toHaveURL((url) => decodeURIComponent(url.pathname).endsWith(created.records[0].ref));
  const record = await page.request.get(`/api/v1/records/${created.records[0].ref}`);
  expect((await record.json()).payload.body.ru).toBe(text);
  await page.goBack();
  await page.getByRole("link", { name: "Карта памяти", exact: true }).click();
  await expect(page.getByRole("application").first()).toBeVisible();
  await page.keyboard.press("Control+n");
  await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.goBack();
  await expect(field).toBeVisible();
});

test("a thought without an answer keeps its link over a reload and is saved once", async ({ page }) => {
  await page.goto("./");
  const composer = page.locator("form.thought-composer");
  await composer.getByRole("textbox").fill("Сверить с психрометром [[Погрешность влажности В-2: ±2 %]]");
  await page.route("**/api/v1/submit", (route) => route.abort("failed"), { times: 1 });
  await composer.getByRole("button", { name: "Запомнить", exact: true }).click();
  await expect(composer.getByText("Ждёт связи: 1")).toBeVisible();
  await expect(composer.getByRole("textbox")).toHaveValue("");
  // Only the browser replays its own queued thought, with exactly the same links.
  const submitted = page.waitForResponse((r) => r.url().endsWith("/api/v1/submit"));
  await page.reload();
  const response = await submitted;
  expect(response.status(), await response.text()).toBe(200);
  const saved = await response.json();
  expect(saved.replayed).toBeUndefined();
  const links = await page.request.get(`/api/v1/records/${saved.records[0].ref}/links`);
  expect(await links.json()).toEqual([expect.objectContaining({ rel: "see_also", direction: "out" })]);
});

test("the English mobile home keeps a draft while switching between the keeper and the column", async ({
  page,
}, info) => {
  await page.addInitScript(() => localStorage.setItem("amemo.locale", "en"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");
  const field = page.locator("textarea[data-home-input]");
  await expect(page.locator(".thought-suggestions li a").first()).toBeVisible();
  const figure = page.getByRole("banner").locator(".sbar__catalyst");
  await expect(figure).toBeInViewport();
  await page.screenshot({
    path: info.outputPath("capture-home-phone.png"),
    animations: "disabled",
    scale: "css",
  });
  await field.fill("A thought to finish here");
  const menu = columnButton(page);
  const column = page.getByRole("navigation", { name: "Sections" });
  await figure.click();
  const status = page.getByRole("dialog", { name: "Catalyst" });
  await expect(status).toBeVisible();
  await status.getByRole("button", { name: "Close", exact: true }).click();
  await expect(figure).toBeFocused();
  await menu.click();
  const keeper = column.getByRole("button", { name: "Catalyst", exact: true });
  await keeper.click();
  const panel = page.locator("#agent-chat-panel");
  await expect(panel).toBeVisible();
  await expect(column).toBeHidden();
  // the talk is a page of a phone: it has the whole screen, and the capture stays underneath
  const sheet = await panel.boundingBox();
  expect(sheet?.x).toBe(0);
  expect(sheet?.y).toBe(0);
  expect(sheet?.width).toBe(await page.evaluate(() => document.documentElement.clientWidth));
  await panel.getByRole("button", { name: "Back", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(figure).toBeFocused();
  await menu.click();
  await expect(column).toBeVisible();
  await menu.click();
  await expect(field).toHaveValue("A thought to finish here");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await menu.click();
  await column.getByRole("link", { name: "Memory Map", exact: true }).click();
  await expect(page.getByRole("application")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to capture" })).toBeHidden();
  await menu.click();
  await column.getByRole("link", { name: "Capture", exact: true }).click();
  await expect(field).toHaveValue("A thought to finish here");
});

test("the profile personalizes the greeting and related thoughts lead to a real record", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("amemo.theme", "dark"));
  await page.goto("./");
  await page.getByRole("button", { name: /Профиль$/u }).click();
  const settings = page.getByRole("dialog");
  await settings.getByRole("button", { name: /^(Изменить|Подписать|Сделать)$/ }).click();
  const card = page.getByRole("dialog", { name: "Pass Card" });
  await card.getByRole("textbox", { name: "Имя", exact: true }).fill("Саша");
  const state = process.env.AMEMO_E2E_STATE;
  if (!state) throw new Error("Missing test state");
  const door = join(state, "keys", "door");
  const origin = new URL(page.url()).origin;
  await page.route(
    (url) =>
      url.origin === origin && ["/api/v1/identity/window", "/api/v1/people/me/sign"].includes(url.pathname),
    async (route) => {
      if (!existsSync(door)) await route.fetch(); // The first refusal creates the test service's door.
      const headers = { ...route.request().headers(), "x-amemo-door": readFileSync(door, "ascii").trim() };
      await route.continue({ headers });
    },
  );
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith("/api/v1/identity") && r.ok(),
  );
  await card.getByRole("button", { name: /^Подписать/ }).click();
  await saved;
  await expect(card.getByRole("status")).toHaveText("Подписана");
  await card.getByRole("button", { name: "Готово" }).click();
  await card.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByRole("heading", { name: /, Саша$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Саша, Профиль", exact: true })).toBeVisible();
  const suggestions = page.locator(".thought-suggestions");
  await expect(suggestions.getByRole("link").first()).toBeVisible();
  await expect(page.locator(".keeper-status")).toBeInViewport();
  await page.screenshot({ path: info.outputPath("capture-home.png"), animations: "disabled", scale: "css" });
  const field = page.locator("textarea[data-home-input]");
  await field.fill("погрешность влажности");
  const hit = suggestions
    .getByRole("link")
    .filter({ hasText: /Погрешность влажности/ })
    .first();
  await expect(hit).toBeVisible();
  const href = await hit.getAttribute("href");
  await hit.click();
  expect(new URL(page.url()).pathname).toBe(new URL(href ?? "", page.url()).pathname);
  await page.goBack();
  await expect(field).toHaveValue("погрешность влажности");
});
