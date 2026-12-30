// «Состоит из» on the page of a record: its parts as rows, and the menu that splits the record, makes a group of it
// and opens the groups it is in.
import type { Page } from "@playwright/test";

/** The rows of one relation, up to five links in all. */
export const relation = (page: Page, word: string) =>
  page.locator(".facts__row--links").filter({ has: page.locator("dt", { hasText: word }) });

/** A row of «⋯» of the line «Состоит из». */
export async function ofParts(page: Page, item: RegExp) {
  const word = relation(page, "Состоит из").or(relation(page, "Made of")).locator("dt");
  await word.getByRole("button", { name: /^(Меню|Menu)$/ }).click();
  await page.getByRole("menuitem", { name: item }).click();
}
