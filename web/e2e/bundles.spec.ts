import { expect, test } from "@playwright/test";
import { chooseValue, selectButton } from "./select";

test("the old export address opens Reading in settings", async ({ page }) => {
  await page.goto("./bundles");
  const win = page.locator(".setwin");
  await chooseValue(page, selectButton(win, "Для чего"), "read");
  await expect(page).not.toHaveURL(/\/bundles/);
  const sent = page.waitForRequest((r) => r.url().endsWith("/bundles/export"));
  await win.getByRole("button", { name: /^Выгрузить [0-9]/ }).click();
  expect((await sent).postDataJSON()).toMatchObject({ anthology: true, with_files: false });
});

test("импорт из старой вкладки, проверка и переход к записям", async ({ page }) => {
  await page.goto("./bundles?tab=import");
  const win = page.locator(".setwin");
  const drop = win.locator(".transfer__drop");
  await expect(drop).toHaveCSS("margin-top", "24px");
  await expect(drop.getByRole("button", { name: "Выбрать файл" })).toHaveCSS("width", "168px");
  const offset = await drop.evaluate((el) => {
    const frame = el.getBoundingClientRect();
    const button = el.querySelector("button")?.getBoundingClientRect();
    return button && Math.abs(button.left + button.right - frame.left - frame.right) / 2;
  });
  expect(offset).toBeLessThan(1);
  await win
    .locator('input[type="file"]')
    .setInputFiles({ name: "зима.zip", mimeType: "application/zip", buffer: Buffer.from("PK") });
  const add = win.getByRole("button", { name: "Добавить 5" });
  await expect(add).toBeVisible();
  const cancel = win.locator(".transfer__foot").getByRole("button", { name: "Отмена" });
  await expect(cancel).toHaveCSS("width", await add.evaluate((el) => getComputedStyle(el).width));
  await win.locator(".uiradio", { hasText: "Не доверять" }).click();
  const put = page.waitForRequest(
    (r) => r.url().endsWith("/bundles/import") && r.postDataJSON().dry_run === false,
  );
  await add.click();
  expect((await put).postDataJSON().trust).toBe("review");
  await win.getByRole("link", { name: "Открыть", exact: true }).click();
  await expect(page).toHaveURL(/\/records/);
  await expect(win).toHaveCount(0);
});

test("повреждённая подборка — импорт недоступен", async ({ page }) => {
  await page.goto("./bundles?tab=import");
  const win = page.locator(".setwin");
  await win
    .locator('input[type="file"]')
    .setInputFiles({ name: "битый.zip", mimeType: "application/zip", buffer: Buffer.from("PK") });
  await expect(win.getByText("Повреждены части: atoms.jsonl")).toBeVisible();
  await expect(win.getByRole("button", { name: /^Добавить/ })).toHaveCount(0);
});
