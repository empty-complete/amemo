// The search window as the browser tests meet it (features/find), in either language.
import { expect, type Page } from "@playwright/test";

/** «Найти», wherever it stands: the window comes from it and gives the focus back to it. */
export const searchButton = (page: Page) =>
  page.locator('[aria-keyshortcuts~="Control+K"]').filter({ visible: true }).first();

/** The field of the window; there is none while the window is closed. */
export const searchField = (page: Page) => page.getByRole("search").getByRole("combobox");

/** Opens the window by its button and gives its field. */
export async function openSearch(page: Page) {
  await searchButton(page).click();
  await expect(searchField(page)).toBeFocused();
  return searchField(page);
}

/** The page of all results with these words. */
export async function searchAll(page: Page, words: string) {
  const field = await openSearch(page);
  await field.fill(words);
  await field.press("Shift+Enter");
  await expect(field).toHaveCount(0);
}
