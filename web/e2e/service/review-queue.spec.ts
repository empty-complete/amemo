import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { chooseValue, selectButton } from "../select";

test("the operator can reach an older review and filter by its pinned revision across the whole queue", async ({
  page,
}) => {
  const fixture = resolve("e2e/service/seed-review-queue.py");
  const seeded = execFileSync(process.env.AMEMO_PYTHON ?? "python", [fixture], { encoding: "utf8" });
  const { prefix, label, id, about, object } = JSON.parse(seeded) as {
    prefix: string;
    label: string;
    id: string;
    about: string;
    object: string;
  };
  await page.goto(`./review/${id}?state=done&q=${encodeURIComponent(prefix)}`);
  const list = page.getByRole("listbox", { name: "Очередь проверки" });
  const count = page.locator("#review-title .count");
  const more = page.getByRole("button", { name: "Показать ещё", exact: true });
  await expect(count).toHaveText("502");
  await expect(page.locator("#ritem-title")).toHaveText(label);
  await expect(list.getByRole("option", { name: new RegExp(label) })).toHaveCount(0);

  const cursors = new Set<string>();
  for (let i = 0; i < 10; i++) {
    const request = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/review/queue" && url.searchParams.has("cursor") && response.ok();
    });
    await more.click();
    cursors.add(new URL((await request).url()).searchParams.get("cursor") ?? "");
  }
  expect(cursors.size).toBe(10);
  await expect(more).toHaveCount(0);
  await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(list.getByRole("option", { selected: true })).toContainText(label);

  // the choices sit behind one «Фильтры» button beside the search
  await page.getByRole("button", { name: /^Фильтры/ }).click();
  const filters = page.getByRole("dialog", { name: "Фильтры" });
  await chooseValue(page, selectButton(filters, "Документ"), object);
  await expect(count).toHaveText("1");
  await chooseValue(page, selectButton(filters, "Объект"), about);
  await chooseValue(page, selectButton(filters, "Причина"), "calibration");
  await page.keyboard.press("Escape");
  await expect(filters).toHaveCount(0);
  const find = page.getByRole("searchbox", { name: "Найти в очереди" });
  await find.fill(label);
  await find.press("Enter");
  await expect(list.getByRole("option")).toHaveCount(1);
  await expect(list.getByRole("option")).toContainText(label);
  await expect(count).toHaveText("1");
  await expect(page.locator("#ritem-title")).toHaveText(label);
  await expect(page.locator(".ritem")).toContainText("Первая редакция.");
});
