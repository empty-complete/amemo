// lit-28: «В сети» and «Отозванные» against the real service. The line before «Искать» comes from the service
// (no net); the answers of the look up and of the Retraction Watch list are given inside the browser, so the service
// sends nothing out. One card: «Найти в сети» under «Ещё», the line, «Искать», «Не то». A set: two chosen rows,
// the bar's «В сети», a line per recipient. «Отозванные» under «Ещё»: the line, «Проверить», the count and the
// source.
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, type Route, test } from "@playwright/test";
import { addByPath as addFile, chooseRow } from "./documents";

// a line of text on the page: the pattern step (lit-20) makes it the title, and a card with a title can be looked up
const pdf = (text: string) =>
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
  `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
  "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

async function addByPath(page: Page, name: string, title: string) {
  const file = join(mkdtempSync(join(tmpdir(), "amemo-lookup-")), name);
  writeFileSync(file, Buffer.from(`${pdf(title)}%${randomUUID()}\n`));
  await addFile(page, file);
}

const job = (total: number) => ({
  id: randomUUID(),
  kind: "lookup",
  state: "done",
  total,
  done: total,
  failed: 0,
  started_at: new Date().toISOString(),
  stopped_at: null,
  finished_at: new Date().toISOString(),
});

/** The search itself is answered here; the plan (no net) goes on to the service. years — one answer for each: a single
 * one is sure, of several the person takes one. */
async function answerSearch(page: Page, sent: unknown[], years: number[]) {
  await page.route("**/api/v1/documents/lookup", async (route: Route) => {
    const body = route.request().postDataJSON() as { cards: string[]; search?: boolean };
    if (!body.search) return route.continue();
    sent.push(body);
    const results = body.cards.map((card) => ({
      card,
      label: { en: "Wind loads" },
      state: "found",
      to: "title",
      candidates: years.map((year) => ({
        csl: { title: "Wind loads on facades", DOI: `10.1234/${card.slice(0, 4)}.${year}` },
        line: `Ivanov I. Wind loads on facades. ${year}.`,
        score: 95,
        sure: years.length === 1,
      })),
    }));
    return route.fulfill({ json: { job: job(body.cards.length), results } });
  });
}

test("«В сети» names the recipient before «Искать», for one card and for a set", async ({ page }) => {
  const sent: unknown[] = [];
  const years = [2019];
  await answerSearch(page, sent, years);
  await page.goto("./documents");
  const tag = randomUUID().slice(0, 6);
  const wind = `Wind loads ${tag}`;
  const snow = `Snow loads ${tag}`;
  await addByPath(page, `wind-${tag}.pdf`, wind);
  await addByPath(page, `snow-${tag}.pdf`, snow);

  // one card: the row of «Ещё»; the line names Crossref; nothing is searched before the press
  await page.getByRole("link", { name: wind, exact: true }).click();
  await page.locator(".rec__tools").getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Найти в сети" }).click();
  const dialog = page.getByRole("dialog", { name: "В сети" });
  await expect(dialog.getByText("Название уйдёт в Crossref.")).toBeVisible();
  expect(sent).toEqual([]);
  await dialog.getByRole("button", { name: "Искать" }).click();
  await expect(dialog.getByText("Ivanov I. Wind loads on facades. 2019.")).toBeVisible();
  expect(sent).toHaveLength(1);
  await dialog.getByRole("button", { name: "Не то" }).click();
  await expect(dialog).toHaveCount(0);

  await page.goto("./documents");
  await chooseRow(page, wind);
  await chooseRow(page, snow);
  await page.locator(".docs-select").getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Заполнить карточки…" }).click();
  const fill = page.getByRole("dialog", { name: "Заполнить карточки?" });
  await expect(fill.getByText("2 названия уйдут в Crossref.")).toBeVisible();
  await fill.getByRole("button", { name: "Отмена" }).click();
  expect(sent).toHaveLength(1);

  const taken: unknown[] = [];
  await page.route("**/api/v1/documents/lookup/apply", (route) => {
    taken.push(route.request().postDataJSON().picks[0].candidate);
    return route.fulfill({ json: { applied: 1, refused: [] } });
  });
  await page.locator(".docs-select").getByRole("button", { name: "Снять выбор" }).click();
  await page.getByRole("link", { name: wind, exact: true }).click();
  await page.locator(".rec__tools").getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Найти в сети" }).click();
  await dialog.getByRole("button", { name: "Искать" }).click();
  await dialog.getByRole("button", { name: "Верно" }).click();
  await expect(dialog).toHaveCount(0);

  // of two answers the person takes one
  years.push(2020);
  await page.locator(".rec__tools").getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Найти в сети" }).click();
  await dialog.getByRole("button", { name: "Искать" }).click();
  const which = page.getByRole("dialog", { name: "Какая это работа?" });
  await which.getByText("Ivanov I. Wind loads on facades. 2020.").click();
  await which.getByRole("button", { name: "Принять" }).click();
  await expect(which).toHaveCount(0);
  expect(taken).toEqual([0, 1]);
});

test("«Отозванные» under «Ещё»: the line, then «Проверить», the count and the source", async ({ page }) => {
  let checked = 0;
  await page.route("**/api/v1/documents/retractions/check", (route) => {
    checked += 1;
    return route.fulfill({
      json: {
        checked: 2,
        retracted: [],
        written: 0,
        proposals: 0,
        source: "https://gitlab.com/crossref/retraction-watch-data",
        fetched: new Date().toISOString(),
      },
    });
  });
  await page.goto("./documents");
  await page.locator(".docs-page__head").getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Отозванные работы…" }).click();
  const dialog = page.getByRole("dialog", { name: "Отозванные" });
  await expect(dialog.getByText("Сравним с открытым списком, документы никуда не уйдут.")).toBeVisible();
  expect(checked).toBe(0);
  await dialog.getByRole("button", { name: "Проверить" }).click();
  await expect(dialog.getByText("Отозванных нет")).toBeVisible();
  await expect(dialog.getByText("Сравнили 2 документа с номером DOI")).toBeVisible();
  expect(checked).toBe(1);
});
