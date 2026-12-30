// The settings opened at one place, for every browser test that needs them. The address says which place it is
// (features/settings/places.ts), so a test neither walks the menu nor knows what the place is called.
import { expect, type Locator, type Page } from "@playwright/test";

/** Opens the settings window at the place id («general», «atoms/tags») and gives the place with the line of its «‹»
 * and ×, standing still. The page itself is .setview__page in it.
 * app — the address of the app, when it is not the one the test runs against. */
export async function openPlace(page: Page, id: string, app = "./"): Promise<Locator> {
  await page.goto(`${app}?settings=${id}`);
  const place = page.locator(".setwin .setview__sheet");
  await expect(place.locator(".setview__page")).toBeVisible();
  await still(page);
  return place;
}

/** Waits until the window and its page have come in: what is measured does not move any more. */
export const still = (page: Page) =>
  page.locator(".setwin").evaluate(async (win) => {
    const moves = win
      .getAnimations({ subtree: true })
      .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity);
    // a move that another one replaced is over too
    await Promise.all(moves.map((a) => a.finished.catch(() => undefined)));
  });

/** Closes the window by its cross and waits until it is gone. */
export async function closeSettings(page: Page) {
  await page.locator(".setwin .setview__close").click();
  await expect(page.locator(".setwin")).toHaveCount(0);
}
