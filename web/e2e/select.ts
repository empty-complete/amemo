// The app's select (ui/Select.tsx) as a person drives it: a button named «<value> <label>» opens a list of options.
import { expect, type Locator, type Page } from "@playwright/test";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The trigger of the select named label, inside scope (the page by default). */
export const selectButton = (scope: Page | Locator, label: string) =>
  scope.getByRole("button", { name: new RegExp(`(^|\\s)${esc(label)}$`) });

/** Opens the select trigger and picks the entry whose value attribute is value. */
export async function chooseValue(page: Page, trigger: Locator, value: string) {
  await trigger.click();
  await page.locator(`.crymenu [role="option"]:has([data-value="${value}"])`).click();
}

/** The value of the select trigger, read from React Aria's hidden native select beside it. */
export const selectValue = (trigger: Locator) =>
  trigger.locator("xpath=ancestor::*[contains(concat(' ', @class, ' '), ' uisel ')][1]").locator("select");

/** What the hidden native select holds for the entry with the value "" (React Aria takes no empty key; ui/Select.tsx). */
export const NO_VALUE = "__empty__";

/** «Чьи записи» behind the «Фильтры» of the map (the side panel has a choice of its own). */
export async function pickAuthor(page: Page, name: string) {
  await page.getByRole("button", { name: /^Фильтры/ }).click();
  const panel = page.getByRole("dialog", { name: "Фильтры" });
  await panel.getByRole("button", { name: /Чьи записи/ }).click();
  await page.getByRole("option", { name, exact: true }).click();
  await panel.press("Escape");
  await expect(panel).toHaveCount(0);
}
