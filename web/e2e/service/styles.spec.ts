// Settings → «Стили» against the real service (literature 8.7, lit-25): remove and undo, restore defaults, a file
// (the same file, another with the same name), and «Ещё стили». The download is answered here, in the browser:
// CI makes no request to GitHub.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const NATURE = resolve("../tests/fixtures/csl/nature.csl");

test("the table of styles: remove, undo, restore, from a file, replace and more styles", async ({
  page,
}, info) => {
  await page.goto("./settings");
  await page
    .getByRole("navigation", { name: "Разделы настроек" })
    .getByRole("button", { name: "Стили", exact: true })
    .click();
  const set = page.getByRole("region", { name: "Стили", exact: true });
  const row = (name: string) => set.getByRole("row", { name: new RegExp(name) });
  await expect(row("IEEE")).toBeVisible();

  await row("IEEE").getByRole("button", { name: "Убрать" }).click();
  await expect(set.getByRole("status")).toContainText("Стиль убран.");
  await expect(row("IEEE")).toHaveCount(0);
  await set.getByRole("button", { name: "Вернуть", exact: true }).click();
  await expect(row("IEEE")).toBeVisible();
  await row("APA 7").getByRole("button", { name: "Убрать" }).click();
  await set.getByRole("button", { name: "Вернуть исходные" }).click();
  await expect(row("APA 7")).toBeVisible();

  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    set.getByRole("button", { name: "Из файла" }).click(),
  ]);
  await chooser.setFiles(NATURE);
  await expect(row("^Nature")).toBeVisible();
  const [again] = await Promise.all([
    page.waitForEvent("filechooser"),
    set.getByRole("button", { name: "Из файла" }).click(),
  ]);
  await again.setFiles(NATURE);
  await expect(set.getByText("Уже есть.")).toBeVisible();
  const mine = info.outputPath("nature-mine.csl");
  writeFileSync(
    mine,
    readFileSync(NATURE, "utf8").replace("<title>Nature</title>", "<title>Nature, mine</title>"),
  );
  const [other] = await Promise.all([
    page.waitForEvent("filechooser"),
    set.getByRole("button", { name: "Из файла" }).click(),
  ]);
  await other.setFiles(mine);
  await expect(set.getByText("Заменить стиль?")).toBeVisible();
  await set.getByRole("button", { name: "Заменить", exact: true }).click();
  await expect(row("Nature, mine")).toBeVisible();

  await page.route(
    (url) => url.pathname.endsWith("/api/v1/references/styles/fetch"),
    async (route) => {
      const table = await (await page.request.get("/api/v1/references/styles")).json();
      await route.fulfill({ json: { ...table, added: [] } });
    },
  );
  await set.getByRole("button", { name: "Ещё стили" }).click();
  const more = page.getByRole("dialog", { name: "Ещё стили" });
  await more.getByRole("searchbox", { name: "Поиск" }).fill("nature biotechnology");
  await expect(more.getByText("Стиль скачается с GitHub.")).toBeVisible();
  const fetched = page.waitForRequest((r) => r.url().endsWith("/references/styles/fetch"));
  await more.getByRole("button", { name: "Скачать" }).first().click();
  expect((await fetched).postDataJSON()).toEqual({ id: expect.stringMatching(/^nature-biotechnology/) });
  const audit = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(set.getByRole("link", { name: "Стили проекта CSL, CC BY-SA 3.0" })).toHaveAttribute(
    "href",
    "https://citationstyles.org/",
  );
});
