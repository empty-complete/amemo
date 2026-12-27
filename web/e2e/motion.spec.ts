import { expect, type Page, test } from "@playwright/test";

// The one scenario that looks at the motion of the page: the others work on a page that stands still.
test.skip(({ isMobile }) => isMobile, "the button that opens the settings is in the side bar");

const nav = (page: Page) => page.getByRole("navigation", { name: "Разделы" });
const opener = (page: Page) => nav(page).getByRole("button", { name: /Профиль$/ });

/** The page moves as it does for a person; the returned call makes everything on it faster or slower. */
async function open(page: Page) {
  await page.addInitScript(() => localStorage.removeItem("amemo.motion"));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Animation.enable");
  await page.goto("./");
  await expect(opener(page)).toBeVisible();
  return (playbackRate: number) => cdp.send("Animation.setPlaybackRate", { playbackRate });
}

/** What is moving now: on the dimmed page and on the window over it. */
const moves = (page: Page) =>
  page.locator(".settings-backdrop").evaluate((back) => {
    const names = (el: Element) => el.getAnimations().map((a) => (a as CSSTransition).transitionProperty);
    return [back, ...back.children].map(names);
  });

test("a window that leaves gives the focus back at once and lets the page work", async ({ page }) => {
  const speed = await open(page);
  await opener(page).click();
  const win = page.locator(".setwin");
  await expect(page.getByRole("dialog", { name: "Настройки" })).toBeVisible();
  // 120 ms become 12 s
  await speed(0.01);
  await win.getByRole("button", { name: "Закрыть" }).click();
  await expect(win).toHaveAttribute("data-exiting", "true");
  await expect(opener(page)).toBeFocused();
  await nav(page).getByRole("link", { name: "Карта памяти", exact: true }).click();
  await expect(page).toHaveURL(/view=map/);
  await expect(win).toHaveCount(1);
  await speed(1);
  await expect(win).toHaveCount(0);
});

test("a window grows out of the press; with the effects off it only fades in", async ({ page }) => {
  const speed = await open(page);
  await speed(0.01);
  await opener(page).click();
  const win = page.locator(".setwin");
  await expect(win).toBeVisible();
  expect(await moves(page)).toEqual([["opacity"], ["scale"]]);
  // the button is to the left of the window
  const from = await win.evaluate((el) => el.style.getPropertyValue("--from-x"));
  expect(Number.parseFloat(from)).toBeLessThan(0);
  await page.evaluate(() => localStorage.setItem("amemo.effects", "off"));
  await page.reload();
  await speed(0.01);
  await opener(page).click();
  await expect(win).toBeVisible();
  expect(await moves(page)).toEqual([["opacity"], []]);
});
