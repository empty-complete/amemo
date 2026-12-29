import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { openSearch } from "../find";
import { openPlace } from "../settings";
import { TOKENS } from "./tokens";

// общая служба (AMEMO_TOKENS): статика открыта, API — только по токену; cookie нет
test("вход по токену: без токена — экран входа; неверный — «не подошёл»; верный — интерфейс работает", async ({
  page,
}) => {
  await page.goto("./");
  const dlg = page.getByRole("dialog", { name: "Вход", exact: true });
  await expect(dlg).toBeVisible();
  await dlg.getByLabel("Ключ доступа").fill("wrong-token");
  await dlg.getByRole("button", { name: "Войти" }).click();
  await expect(dlg.getByRole("alert")).toContainText("Ключ не подошёл");
  await dlg.getByLabel("Ключ доступа").fill(TOKENS.writer);
  await dlg.getByRole("button", { name: "Войти" }).click();
  await expect(dlg).toBeHidden();
  await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  await page.getByRole("link", { name: "Карта памяти", exact: true }).click();
  await expect(page.locator("canvas").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Запись", exact: true })).toBeVisible();
});

test("с токеном: PDF источника грузится (pdf.js с заголовком), «Выйти» стирает токен", async ({ page }) => {
  await page.goto("./");
  await page.getByLabel("Ключ доступа").fill(TOKENS.writer);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("dialog", { name: "Вход", exact: true })).toBeHidden();
  await (await openSearch(page)).fill("погрешность влажности");
  await page
    // the record itself: a thought about it, left by another test, names it too
    .getByRole("option", { name: /^Погрешность влажности В-2/ })
    .first()
    .click();
  await page.getByRole("button", { name: /Руководство_МС-1\.pdf, стр\. 12$/ }).click();
  await expect(page.locator(".textLayer mark, mark.q").first()).toBeVisible({ timeout: 15_000 });
  await (await openPlace(page, "profile")).getByRole("button", { name: "Выйти" }).click();
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Вход", exact: true })).toBeVisible();
});

test("токен только для чтения: читает, запись — 403 read_only", async ({ page }) => {
  await page.goto("./");
  await page.getByLabel("Ключ доступа").fill(TOKENS.reader);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("dialog", { name: "Вход", exact: true })).toBeHidden();
  const status = await page.evaluate(async (tok) => {
    const r = await fetch("/api/v1/folders", {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${tok}` },
      body: JSON.stringify({ path: "Проба" }),
    });
    return r.status;
  }, TOKENS.reader);
  expect(status).toBe(403);
});

test("a read-only token can browse record types and open the matching records", async ({ page }) => {
  await page.goto("./");
  await page.getByLabel("Ключ доступа").fill(TOKENS.reader);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("dialog", { name: "Вход", exact: true })).toBeHidden();
  const place = await openPlace(page, "kinds");
  const row = place.getByRole("button", { name: "Вопрос", exact: true });
  await expect(row).toBeVisible();
  await expect(place.getByRole("button", { name: "Новый вид" })).toHaveCount(0);
  await row.click();
  // the same page, only read
  const number = place.getByRole("link", { name: /^\d+ запис/ });
  await expect(number).toBeVisible();
  await expect(place.getByRole("textbox")).toHaveCount(0);
  await expect(place.getByRole("button", { name: "Свойство" })).toHaveCount(0);
  await number.click();
  await expect(page.locator("main .page-head .count")).toBeVisible();
});

test("the read-only vault summary matches the base response and loads the backups on demand", async ({
  page,
}) => {
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/v1/")) apiRequests.push(`${request.method()} ${path}`);
  });
  await page.goto("./base");
  await page.getByLabel("Ключ доступа").fill(TOKENS.reader);
  const loaded = page.waitForResponse((r) => r.url().endsWith("/api/v1/base") && r.ok());
  await page.getByRole("button", { name: "Войти" }).click();
  const { counts } = await (await loaded).json();
  const region = page.locator(".setwin");
  await expect(region.locator(".vault-composition").getByRole("definition")).toHaveText(
    ["atoms", "objects", "links"].map((key) => counts[key].toLocaleString("ru")),
  );
  expect(apiRequests).not.toContain("GET /api/v1/backups");
  await region.getByRole("button", { name: "Бэкапы" }).click();
  await expect(region.getByRole("definition").filter({ hasText: "meteo" })).toBeVisible();
  await expect(region.getByRole("table", { name: "Бэкапы" })).toBeVisible();
  expect(apiRequests).not.toContain("GET /api/v1/graph");
  expect(apiRequests.every((r) => r.startsWith("GET "))).toBe(true);
});

test("without access the sign-in screen offers the drafts left in this browser; nothing is removed", async ({
  page,
}) => {
  const drafts = {
    "amemo.draft:new:none": JSON.stringify({
      kind: "note",
      label: "Замер у мачты",
      summary: "",
      body: "Ветер 18 м/с.",
    }),
    "amemo.draft:edit:atm:0193b7c2-5e1a-7d40-9f2e-00000000001e": JSON.stringify({
      kind: "note",
      label: "",
      body: "",
    }),
  };
  await page.addInitScript((d) => {
    for (const [k, v] of Object.entries(d)) if (!localStorage.getItem(k)) localStorage.setItem(k, v);
  }, drafts);
  await page.goto("./");
  const dlg = page.getByRole("dialog", { name: "Вход", exact: true });
  const list = dlg.getByRole("region", { name: "Черновики на этом устройстве" });
  await expect(dlg.locator(".uicheck__text")).toHaveCSS("font-size", "14px");
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(list.locator(".signin__name")).toHaveCSS("-webkit-line-clamp", "2");
  // a draft with no text is not listed
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("listitem")).toContainText("Замер у мачты");
  const file = page.waitForEvent("download");
  await list.getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Скачать" }).click();
  const got = await file;
  expect(got.suggestedFilename()).toBe("Замер у мачты.md");
  const path = await got.path();
  expect(readFileSync(path, "utf8")).toBe("# Замер у мачты\n\nВетер 18 м/с.");
  expect(
    await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("amemo.draft:")).length),
  ).toBe(2);
});
