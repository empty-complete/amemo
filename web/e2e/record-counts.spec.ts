import { expect, test } from "@playwright/test";

test("the filter counts the whole list without reading another page", async ({ page }) => {
  await page.addInitScript(() => {
    const records = Array.from({ length: 240 }, (_, i) => ({
      ref: `atm:0193a000-0000-7000-8000-${String(i + 1).padStart(12, "0")}`,
      target: "atom",
      kind_or_class: "note",
      label: `Наблюдение ${i + 1}`,
      status: "verified",
      // Keep each folder of the sidebar tree within one page too.
      folder: i % 2 ? "Север" : "Юг",
      agent: "person:vera",
      tags: i < 200 ? ["поле"] : ["лес"],
      recorded_at: "2026-12-01T10:00:00Z",
    }));
    sessionStorage.setItem("amemo.mock.db", JSON.stringify({ records }));
  });
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/records/counts")) requests.push(url.searchParams.get("by") ?? "");
    if (url.pathname.endsWith("/api/v1/records") && url.searchParams.has("cursor")) requests.push("page");
  });
  await page.goto("./records");
  const count = page.locator(".page-head .count");
  await expect(count).toHaveText("240 записей");
  expect(requests).toEqual([]);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Фильтры" }).click();
  await page.getByRole("option", { name: "Тег" }).click();
  const forest = page.getByRole("option", { name: "лес" });
  await expect(forest).toContainText("40");
  await forest.click();
  await page.keyboard.press("Escape");
  await expect(count).toHaveText("40 записей");
  expect(requests).toContain("tag");
  expect(requests).not.toContain("page");
});
