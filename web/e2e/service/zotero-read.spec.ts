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

for (const lang of ["ru", "en"]) {
  test(`changing collections keeps groups and waits for a read (${lang})`, async ({ page }) => {
    const ru = lang === "ru";
    await page.addInitScript((locale) => localStorage.setItem("amemo.locale", locale), lang);
    await page.setViewportSize({ width: ru ? 390 : 1024, height: 844 });
    const calls: unknown[] = [];
    const group = { library: "group:42", name: "Lab" };
    const saved = { library: group.library, enabled: true, read_at: null };
    const collection = { key: "C2D3E4F5", name: "Glass", parent: null };
    const view = {
      enabled: true,
      picked: [collection.key],
      whole: false,
      notes: false,
      read_at: "2026-12-27T09:00:00Z",
      groups: [saved],
      job: null,
      zotero: { state: "ready", version: "10.0.11" },
    };
    await page.route(
      (url) => url.pathname === "/api/v1/zotero",
      (route) => route.fulfill({ json: view }),
    );
    await page.route("**/api/v1/zotero/collections", (route) =>
      route.fulfill({ json: { collections: [collection], groups: [group] } }),
    );
    await page.route("**/api/v1/zotero/pick", (route) => {
      const body = route.request().postDataJSON();
      calls.push(body);
      if ("groups" in body) saved.enabled = body.groups.includes(group.library);
      else Object.assign(view, body);
      return route.fulfill({ json: view });
    });
    await page.route(
      (url) => url.pathname === "/api/v1/zotero/read",
      (route) => {
        calls.push("read");
        return route.abort();
      },
    );
    const place = await openPlace(page, "documents/library");
    const all = place.getByRole("button", { name: ru ? "Выбрать всё" : "Select all", exact: true });
    const part = place.getByRole("button", { name: ru ? "Выбрать часть" : "Choose a part", exact: true });
    const refresh = place.getByRole("button", { name: ru ? "Обновить" : "Refresh", exact: true });
    const groups = place.getByRole("switch", { name: group.name });
    const field = place.getByRole("combobox", { name: ru ? "Коллекции" : "Collections" });
    const highlights = place.getByRole("switch", { name: ru ? "Выделения в PDF" : "Highlights in PDF" });
    await expect(highlights).toBeVisible();
    await expect(field).toBeVisible();
    await expect(place.getByText(collection.name, { exact: true })).toBeVisible();
    await all.click();
    await expect(place.getByText(ru ? "Вся библиотека" : "Whole library", { exact: true })).toBeVisible();
    await expect(field).toHaveCount(0);
    await expect(groups).toBeChecked();
    await part.click();
    await expect(field).toBeVisible();
    await expect(place.getByText(collection.name, { exact: true })).toHaveCount(0);
    await expect(groups).toBeChecked();
    await expect(refresh).toBeEnabled();
    await groups.click();
    await expect(place.getByText(ru ? "Выберите, что читать" : "Choose what to read")).toBeVisible();
    await expect(refresh).toBeDisabled();
    expect(calls).toEqual([{ whole: true, picked: [] }, { whole: false, picked: [] }, { groups: [] }]);
  });
}
