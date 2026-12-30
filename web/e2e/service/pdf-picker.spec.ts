import { expect, test } from "@playwright/test";
import { passage, pickerPdf, pickerReady } from "../picker-pdf";

test("a fact saved from the picker reopens with the verified passage on the second sheet", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./new?kind=fact");
  await page.getByRole("textbox", { name: "Название" }).fill("Наблюдения на северной башне");
  await page.getByRole("button", { name: "Все поля" }).click();
  await page.getByRole("button", { name: "Добавить источник" }).click();
  const dialog = page.getByRole("dialog", { name: "Источник", exact: true });
  const added = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().includes("/api/v1/documents/add?"),
  );
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "northern-tower.pdf",
    mimeType: "application/pdf",
    buffer: pickerPdf(2),
  });
  const response = await added;
  expect(response.ok(), await response.text()).toBe(true);
  const [file] = (await response.json()).added;
  await pickerReady(page, 1);
  await dialog.getByRole("button", { name: "Следующая страница" }).click();
  await pickerReady(page, 2);
  const line = dialog.locator('[data-page="2"] .textLayer span', { hasText: passage });
  await expect(line).toBeInViewport();
  await line.evaluate((el) => {
    window.getSelection()?.selectAllChildren(el);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await pickerReady(page, 2, passage);
  await dialog.getByRole("button", { name: "Предыдущая страница" }).click();
  await expect(dialog.locator(".pdf__goto")).toHaveValue("1");
  await dialog.getByRole("button", { name: "Добавить", exact: true }).click();
  const sources = page.getByRole("region", { name: "Источники", exact: true });
  await expect(sources).toContainText("стр. файла 2");
  await expect(sources.locator("q")).toHaveText(passage);
  const submitted = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/api/v1/submit"),
  );
  await page.getByRole("main").getByRole("button", { name: "Готово", exact: true }).click();
  const saved = await submitted;
  expect(saved.status(), await saved.text()).toBe(200);
  const [{ ref }] = (await saved.json()).records;
  const record = await (await page.request.get(`/api/v1/records/${ref}`)).json();
  expect(record.payload.sources).toMatchObject([
    {
      object: `obj:${file.id}`,
      object_version: file.version,
      quote: passage,
      selectors: [{ type: "page", value: "2" }],
    },
  ]);
  expect(record.sources[0]).toMatchObject({ quote: passage, verdict: "ok" });
  await page.setViewportSize({ width: 1024, height: 844 });
  await page.goto(`./atom/${ref}`);
  await page.getByRole("button", { name: /, стр\. 2$/ }).click();
  const beside = page.getByRole("complementary", { name: "Источник", exact: true });
  await expect(beside.locator('[data-page="2"] mark.q')).toHaveText(passage, { timeout: 15_000 });
});
