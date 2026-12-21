import { expect, type Page } from "@playwright/test";

/** The sample folder hierarchy belongs to the original main crystal. Newly
 * captured notes in an inbox can be more recent than every sample record. */
export async function openSampleCrystal(page: Page) {
  const response = await page.request.get("/api/v1/crystals");
  expect(response.ok()).toBe(true);
  const { crystals }: { crystals: { id: string; main: boolean }[] } = await response.json();
  const main = crystals.find((c) => c.main);
  if (!main) throw new Error("Missing main crystal in the sample");
  if (crystals.length > 1) {
    const row = page.locator("#sidebar .crystal-branch > .folder-row").filter({
      has: page.locator(`a[href*="${main.id}"]`),
    });
    const toggle = row.getByRole("button");
    await expect(toggle).toBeVisible();
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  }
  return main.id;
}
