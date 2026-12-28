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

// a line of text on the page: the pattern step (lit-20) makes it the title, and a card with a title can be looked up
const pdf = (text: string) =>
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
  `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
  "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

async function addByPath(page: Page, name: string, title: string) {
  const file = join(mkdtempSync(join(tmpdir(), "amemo-lookup-")), name);
  writeFileSync(file, Buffer.from(`${pdf(title)}%${randomUUID()}\n`));
  await page.getByLabel("Путь").fill(file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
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

/** The search itself is answered here; the plan (no net) goes on to the service. */
async function answerSearch(page: Page, sent: unknown[]) {
  await page.route("**/api/v1/documents/lookup", async (route: Route) => {
    const body = route.request().postDataJSON() as { cards: string[]; search?: boolean };
    if (!body.search) return route.continue();
    sent.push(body);
    const results = body.cards.map((card) => ({
      card,
      label: { en: "Wind loads" },
      state: "found",
      to: "title",
      candidates: [
        {
          csl: { title: "Wind loads on facades", DOI: `10.1234/${card.slice(0, 4)}` },
          line: "Ivanov I. Wind loads on facades. 2019.",
          score: 95,
          sure: true,
        },
      ],
    }));
    return route.fulfill({ json: { job: job(body.cards.length), results } });
  });
}

test("«В сети» names the recipient before «Искать», for one card and for a set", async ({ page }) => {
  const sent: unknown[] = [];
  await answerSearch(page, sent);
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

  // a set: the bar of chosen rows opens the same window with a line per recipient
  await page.goto("./documents");
  // the row box is the app's Check: its input lies under the drawn box, the person presses the label
  await page.getByRole("checkbox", { name: wind }).locator("xpath=ancestor::label[1]").click();
  await page.getByRole("checkbox", { name: snow }).locator("xpath=ancestor::label[1]").click();
  await page.locator(".docs-select").getByRole("button", { name: "В сети" }).click();
  await expect(dialog.getByText("2 названия уйдут в Crossref.")).toBeVisible();
  await dialog.getByRole("button", { name: "Искать" }).click();
  await expect(dialog.getByRole("checkbox")).toHaveCount(2);
  expect(sent).toHaveLength(2);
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
  await page.getByRole("button", { name: "Отозванные" }).click();
  const dialog = page.getByRole("dialog", { name: "Отозванные" });
  await expect(dialog.getByText("Список скачается с GitLab.")).toBeVisible();
  expect(checked).toBe(0);
  await dialog.getByRole("button", { name: "Проверить" }).click();
  await expect(dialog.getByText("Отозвано: 0")).toBeVisible();
  await expect(dialog.getByText("Источник: gitlab.com/crossref/retraction-watch-data")).toBeVisible();
  expect(checked).toBe(1);
});
