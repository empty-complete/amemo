import { expect, test } from "@playwright/test";
import { selectButton } from "../select";
import { openPlace } from "../settings";
import { readZotero } from "./documents";
import { fakeZotero } from "./fake-zotero";

fakeZotero();

test("choosing Zotero starts with the whole library and never sends cards", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/zotero/send")) writes.push(r.url());
  });
  const first = await openPlace(page, "documents/library");
  await expect(selectButton(first, "Менеджер")).toContainText("Не выбран");
  await expect(first.getByText("Коллекции")).toHaveCount(0);
  const zotero = await readZotero(page, true);
  const documents = await (await page.request.get("/api/v1/records?kind=document&limit=50")).json();
  const labels = JSON.stringify(documents);
  expect(labels).toContain("Stone and Glass: A Field Guide");
  expect(labels).not.toContain("Черновик обзора, который убрали");

  await selectButton(zotero, "Менеджер").click();
  await page.getByRole("option", { name: "Не выбран" }).click();
  await expect(zotero.getByText("Вся библиотека", { exact: true })).toHaveCount(0);
  expect(writes).toEqual([]);
});
