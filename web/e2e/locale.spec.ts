import { expect, test } from "@playwright/test";
import { MOCK_APP, stillProfile } from "./russian-profile";
import { chooseValue, selectButton, selectValue } from "./select";
import { openPlace } from "./settings";

test.use({ locale: "ru-RU", storageState: stillProfile(MOCK_APP) });

test("a fresh profile opens in English and remembers Russian after reopening", async ({ page, context }) => {
  const general = await openPlace(page, "general");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await expect(selectValue(selectButton(general, "Language"))).toHaveValue("en");
  expect(await page.evaluate(() => localStorage.getItem("amemo.locale"))).toBeNull();
  await chooseValue(page, selectButton(general, "Language"), "ru");
  await expect(page.getByRole("dialog", { name: "Настройки" })).toBeVisible();
  await page.close();
  const reopened = await context.newPage();
  const again = await openPlace(reopened, "general");
  await expect(reopened.getByRole("dialog", { name: "Настройки" })).toBeVisible();
  await expect(selectValue(selectButton(again, "Язык"))).toHaveValue("ru");
});
