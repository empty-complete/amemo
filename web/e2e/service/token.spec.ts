import { expect, test } from "@playwright/test";
import { TOKENS } from "./tokens";

// общая служба (AMEMO_TOKENS): статика открыта, API — только по токену; cookie нет
test("вход по токену: без токена — экран входа; неверный — «не подошёл»; верный — интерфейс работает", async ({
  page,
}) => {
  await page.goto("./");
  const dlg = page.getByRole("dialog", { name: "Вход в общую службу" });
  await expect(dlg).toBeVisible();
  await dlg.getByLabel("Токен").fill("wrong-token");
  await dlg.getByRole("button", { name: "Войти" }).click();
  await expect(dlg.getByRole("alert")).toContainText("Токен не подошёл");
  await dlg.getByLabel("Токен").fill(TOKENS.writer);
  await dlg.getByRole("button", { name: "Войти" }).click();
  await expect(dlg).toBeHidden();
  await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  await page.getByRole("link", { name: "Карта памяти", exact: true }).click();
  await expect(page.locator("canvas").first()).toBeVisible();
  await expect(page.getByRole("banner").getByRole("button", { name: "Запомнить" })).toBeVisible();
});

test("с токеном: PDF источника грузится (pdf.js с заголовком), «Выйти» стирает токен", async ({ page }) => {
  await page.goto("./");
  await page.getByLabel("Токен").fill(TOKENS.writer);
  await page.getByRole("button", { name: "Войти" }).click();
  await page.getByRole("combobox", { name: "Найти в памяти" }).fill("погрешность влажности");
  await page.keyboard.press("Enter");
  await page
    .getByRole("link", { name: /Погрешность влажности В-2/ })
    .first()
    .click();
  await expect(page.locator(".textLayer mark, mark.q").first()).toBeVisible({ timeout: 15_000 });
  await page.goto("./settings");
  await page.getByRole("button", { name: "Выйти" }).click();
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Вход в общую службу" })).toBeVisible();
});

test("токен только для чтения: читает, запись — 403 read_only", async ({ page }) => {
  await page.goto("./");
  await page.getByLabel("Токен").fill(TOKENS.reader);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("dialog", { name: "Вход в общую службу" })).toBeHidden();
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

test("a read-only token can browse atom types and open the matching records", async ({ page }) => {
  await page.goto("./kinds");
  await page.getByLabel("Токен").fill(TOKENS.reader);
  await page.getByRole("button", { name: "Войти" }).click();
  const region = page.getByRole("region", { name: "Виды атомов" });
  await region.getByRole("link", { name: /Вопрос/ }).waitFor();
  await expect(region.getByRole("link", { name: "Настроить шаблоны" })).toHaveCount(0);
  await region.getByRole("link", { name: /Вопрос/ }).click();
  await expect(page.getByRole("heading", { name: "Вопрос", exact: true })).toBeVisible();
  await expect(page.locator("main .page-head .count")).toBeVisible();
});

test("the read-only vault summary matches the base response and loads diagnostics on demand", async ({
  page,
}) => {
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/v1/")) apiRequests.push(`${request.method()} ${path}`);
  });
  await page.goto("./base");
  await page.getByLabel("Токен").fill(TOKENS.reader);
  const loaded = page.waitForResponse((r) => r.url().endsWith("/api/v1/base") && r.ok());
  await page.getByRole("button", { name: "Войти" }).click();
  const { counts } = await (await loaded).json();
  const region = page.getByRole("region", { name: "О хранилище" });
  await expect(region.getByRole("definition")).toHaveText(
    ["atoms", "entities", "objects", "links"].map((key) => counts[key].toLocaleString("ru")),
  );
  expect(apiRequests).not.toContain("GET /api/v1/review/stats");
  expect(apiRequests).not.toContain("GET /api/v1/backups");
  await region.getByText("Служебные сведения").click();
  await expect(region.getByRole("table", { name: "Записи по статусам" })).toContainText("Проверено");
  await expect(region.getByRole("table", { name: "Очередь по причинам" })).toContainText("правка");
  await expect(region.getByRole("table", { name: "Пакеты" })).toContainText("meteo");
  await expect(region.getByRole("table", { name: "Бэкапы" })).toBeVisible();
  expect(apiRequests).not.toContain("GET /api/v1/graph");
  expect(apiRequests.every((r) => r.startsWith("GET "))).toBe(true);
});
