import { expect, type Page } from "@playwright/test";

async function sample(page: Page) {
  const response = await page.request.get("/api/v1/crystals");
  expect(response.ok()).toBe(true);
  const { crystals }: { crystals: { id: string; main: boolean }[] } = await response.json();
  const main = crystals.find((c) => c.main);
  if (!main) throw new Error("Missing main crystal in the sample");
  return { main, multiple: crystals.length > 1 };
}

/** An own kind is in the crystal as soon as it is saved; this adds the whole library, in the sample only. */
export async function activateSampleLibrary(page: Page) {
  const { main } = await sample(page);
  const root = `/api/v1/crystals/${main.id}/ontology`;
  const proposal = await page.request.post(`${root}/preview`, { data: { library: true } });
  expect(proposal.ok()).toBe(true);
  const { preview, conflicts, generation } = await proposal.json();
  expect(conflicts).toEqual([]);
  expect(preview).toBeTruthy();
  const result = await page.request.post(`${root}/apply`, { data: { preview } });
  expect(result.ok()).toBe(true);
  expect((await result.json()).generation).toBe(generation + 1);
  return main.id;
}

/** The sample folder hierarchy belongs to the original main crystal. Newly
 * captured notes in an inbox can be more recent than every sample record. */
export async function openSampleCrystal(page: Page) {
  const { main, multiple } = await sample(page);
  if (multiple) await openCrystalBranch(page, main.id);
  return main.id;
}

export async function openCrystalBranch(page: Page, id: string) {
  const row = page.locator("#sidebar .crystal-branch > .folder-row").filter({
    has: page.locator(`a[href*="${id}"]`),
  });
  const toggle = row.getByRole("button");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}
