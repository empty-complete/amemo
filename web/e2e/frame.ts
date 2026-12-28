// The frame as the browser tests meet it: the left column, which a narrow window keeps behind its button, and the
// search, a window over the page. Both are found by what they are, so a test works in either language.
import { expect, type Page } from "@playwright/test";

/** The left column. */
export const column = (page: Page) => page.locator("#sidebar");

/** The button of the column: in a wide window it folds it, in a narrow one it brings it over the page. */
export const columnButton = (page: Page) => page.locator(".bar__fold");

/** The column on the screen: a narrow window is asked for it, in a wide one it stands there already. */
export async function openColumn(page: Page) {
  const nav = column(page);
  await columnButton(page).waitFor();
  if (await nav.isHidden()) await columnButton(page).click();
  await expect(nav).toBeVisible();
  return nav;
}

/** The field of the search window. */
export const searchField = (page: Page) => page.getByRole("dialog").getByRole("combobox");

/** Opens the search window by its key and gives its field. */
export async function openSearch(page: Page) {
  await columnButton(page).waitFor();
  await page.keyboard.press("Control+k");
  await expect(searchField(page)).toBeFocused();
  return searchField(page);
}
