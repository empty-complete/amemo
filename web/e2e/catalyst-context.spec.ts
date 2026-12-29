import { expect, test } from "@playwright/test";
import { connected, questions } from "./catalyst";

// What a question is about stands in its words: a record chosen on the map and one found after «[[» come by their
// names, both go with the question, and the answer leads to them by links.
test("two records go with a question by their names, from the keyboard", async ({ page }) => {
  await connected(page);
  await page.goto("./?view=map&kind=parameter");
  const map = page.getByRole("application");
  await expect(map.locator("canvas").first()).toBeVisible();
  await map.press("ArrowRight");
  await map.getByRole("button", { name: "В вопрос", exact: true }).press("Enter");
  await map.getByRole("button", { name: /Спросить Каталиста/ }).press("Enter");
  const panel = page.locator("#agent-chat-panel");
  const field = panel.getByRole("textbox");
  await expect(field).toHaveValue(/^\[\[[^[\]]+\]\]$/);
  const first = await field.inputValue();
  // a name, never an address
  expect(first).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

  await field.press("End");
  await field.pressSequentially(" и [[");
  const names = panel.getByRole("option");
  await expect(names.first()).toBeVisible();
  const another = (await names.allTextContents()).findIndex((name) => !first.includes(name));
  expect(another).toBeGreaterThanOrEqual(0);
  for (let i = 0; i < another; i++) await field.press("ArrowDown");
  await field.press("Enter");
  await field.pressSequentially("чем различаются?");
  await field.press("Control+Enter");
  await expect(field).toHaveValue("");
  // the field is empty at once, the question goes out a moment later
  await expect.poll(async () => (await questions(page)).length).toBe(1);
  const [question] = await questions(page);
  expect(question?.message).toContain(first);
  expect(new Set(question?.seen).size).toBe(2);

  const links = panel.getByRole("article", { name: "Каталист" }).getByRole("link");
  await expect(links).toHaveCount(2);
  const href = (await links.first().getAttribute("href")) ?? "";
  await links.first().press("Enter");
  await expect(page).toHaveURL((url) => url.href.includes(href));
  await page.goBack();
  await expect(links).toHaveCount(2);
  // what went along with the question does not wait for the next one
  await expect(field).toHaveValue("");
});
