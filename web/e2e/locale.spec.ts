import { expect, test } from "@playwright/test";
import { MOCK_APP, stillProfile } from "./russian-profile";
import { chooseValue, selectButton, selectValue } from "./select";

test.use({ locale: "ru-RU", storageState: stillProfile(MOCK_APP) });

test("a fresh profile opens in English and remembers Russian after reopening", async ({ page, context }) => {
  await page.goto("./settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(selectValue(selectButton(page, "Language"))).toHaveValue("en");
  expect(await page.evaluate(() => localStorage.getItem("amemo.locale"))).toBeNull();
  await chooseValue(page, selectButton(page, "Language"), "ru");
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto("./settings");
  await expect(reopened.getByRole("heading", { name: "Настройки", level: 1 })).toBeVisible();
  await expect(selectValue(selectButton(reopened, "Язык"))).toHaveValue("ru");
});
