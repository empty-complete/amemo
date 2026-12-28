// A pasted article, «Латиницей» and «Для LaTeX» against the real service (literature 8.3–8.6, lit-24): the article
// gives the list of its labels; a Russian card goes into Latin script; the LaTeX block reaches the clipboard.
import { expect, test } from "@playwright/test";
import { tick } from "../check";

const RU = {
  type: "article-journal",
  language: "ru",
  title: "Локальная структура турбулентности",
  author: [{ family: "Колмогоров", given: "Андрей Николаевич" }],
  "container-title": "Доклады Академии наук СССР",
  volume: "30",
  page: "299-303",
  issued: { "date-parts": [[1941]] },
};

test("a pasted text gives the list of its labels, in Latin script and for LaTeX", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const n = Date.now() % 1_000_000;
  const folder = `Латиница ${n}`;
  await page.goto("./");
  // the cookie of the person (granted to same-origin requests): a card body is written by a person, not a program
  const session = await page.request.get("/api/v1/session", { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect((await session.json()).agent).toBe("person:e2e");
  const headers = { origin: new URL(page.url()).origin };
  const sent = await page.request.post("/api/v1/submit", {
    headers,
    data: {
      proposals: [
        {
          target: "atom",
          payload: { ref: "@c", kind: "document", label: { ru: "Колмогоров 1941" }, bib: RU },
        },
      ],
    },
  });
  expect(sent.ok(), await sent.text()).toBe(true);
  const ref = (await sent.json()).records[0].ref as string;
  const card = await (await page.request.get(`/api/v1/records/${ref}`)).json();
  const key = card.payload.bib["citation-key"] as string;
  expect(key).toMatch(/^kolmogorov1941/);
  expect(
    (await page.request.patch(`/api/v1/records/${ref}/folder`, { headers, data: { folder } })).ok(),
  ).toBe(true);

  // a card is no row of the library (literature 5.7): the list shows it under the kind «Документ»
  await page.goto(`./records?folder=${encodeURIComponent(folder)}&kind=document`);
  await page.getByRole("button", { name: "Выбрать записи" }).click();
  await page.getByRole("checkbox").first().click();
  await page
    .getByRole("toolbar", { name: "Выбранные записи" })
    .getByRole("button", { name: "Ещё", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Список литературы…" }).click();
  const dialog = page.getByRole("dialog", { name: "Список литературы" });
  await expect(dialog.getByText(/Колмогоров/)).toBeVisible();

  // a radio of the app (ui/Radios.tsx) keeps its input under the drawn box: the person presses the label
  const label = "xpath=ancestor::label[1]";
  await dialog.getByRole("radio", { name: "По алфавиту" }).locator(label).click();
  await expect(dialog.getByRole("radio", { name: "По алфавиту" })).toBeChecked();
  await dialog.getByRole("radio", { name: "По порядку" }).locator(label).click();
  await expect(dialog.getByRole("radio", { name: "По порядку" })).toBeChecked();
  await dialog.getByRole("button", { name: "Скопировать" }).click();
  // the browser writes the clipboard after the press returns
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toMatch(/^\[1\] А\.Н\. Колмогоров/);

  // the other deeds are in ⋯
  const more = dialog.getByRole("button", { name: "Ещё", exact: true });
  const saved = page.waitForEvent("download");
  await more.click();
  await page.getByRole("menuitem", { name: "Сохранить файл" }).click();
  expect((await saved).suggestedFilename()).toBe("references.txt");

  await more.click();
  await page.getByRole("menuitem", { name: "Вставить текст статьи" }).click();
  const text = dialog.getByRole("textbox", { name: "Вставить текст статьи" });
  // the cursor is there once the menu has gone: the person pastes at once
  await expect(text).toBeFocused();
  await text.fill(`As shown [@${key}] and @ann, \\cite{nobody${n}}.`);
  await expect(dialog.getByText(`@nobody${n}`)).toBeVisible();

  await tick(dialog.getByRole("checkbox", { name: "Латиницей" }));
  await expect(dialog.getByText(/Kolmogorov, Lokalnaya struktura turbulentnosti/)).toBeVisible();
  await expect(dialog.getByText("транслит.")).toBeVisible();

  await more.click();
  await page.getByRole("menuitem", { name: "Для LaTeX" }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain(`\\bibitem{${key}} A.N. Kolmogorov`);
  const block = await page.evaluate(() => navigator.clipboard.readText());
  expect(block).not.toContain("[1]");
  expect(block).not.toContain("транслит.");

  // «Стили…» opens the settings on the page of the styles
  await dialog.getByRole("button", { name: /Стиль$/ }).click();
  await page.getByRole("option", { name: "Стили…" }).click();
  await expect(
    page.getByRole("region", { name: "Библиография" }).getByRole("group", { name: "Стили" }),
  ).toBeVisible();
});

test("a long list shows its count and «Стоп» stops it", async ({ page }) => {
  const job = (state: string) => ({
    id: "0190f5d3-1111-7000-8000-000000000001",
    kind: "list",
    state,
    total: 5000,
    done: 1200,
    failed: 0,
    started_at: "2026-12-26T10:00:00+00:00",
    stopped_at: null,
    finished_at: null,
  });
  let state = "running";
  // the count of 5,000 cards is answered here; the real job is tested in tests/test_reference_job.py
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/references/list"),
    (route) => {
      state = "running";
      return route.fulfill({ status: 202, json: { job: job("running"), missing: [] } });
    },
  );
  await page.route(
    (url) => /\/api\/v1\/(references\/list|documents\/jobs)\/0190f5d3/.test(url.pathname),
    (route) => {
      if (route.request().method() === "POST") state = "stopped";
      return route.fulfill({ json: route.request().method() === "POST" ? job(state) : { job: job(state) } });
    },
  );
  await page.goto("./records");
  await page.getByRole("button", { name: "Выбрать записи" }).click();
  await page.getByRole("checkbox").first().click();
  await page
    .getByRole("toolbar", { name: "Выбранные записи" })
    .getByRole("button", { name: "Ещё", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Список литературы…" }).click();
  const dialog = page.getByRole("dialog", { name: "Список литературы" });
  await expect(dialog.getByText(/^Готово 1\s200 из 5\s000$/)).toBeVisible();
  await dialog.getByRole("button", { name: "Стоп" }).click();
  await expect.poll(() => state).toBe("stopped");
  await dialog.getByRole("button", { name: "Продолжить" }).click();
  await expect.poll(() => state).toBe("running");
});
