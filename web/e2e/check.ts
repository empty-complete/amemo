// The app's checkbox (ui/Check.tsx) as a person drives it: React Aria keeps the real input visually hidden, so
// Playwright's check() finds no point to click; the person clicks the drawn box, which is the input's label.
import { expect, type Locator } from "@playwright/test";

/** Sets the checkbox to on by clicking its box (no click when it already is). */
export async function tick(box: Locator, on = true) {
  if ((await box.isChecked()) !== on) await box.locator("xpath=ancestor::label[1]").click();
  if (on) await expect(box).toBeChecked();
  else await expect(box).not.toBeChecked();
}
