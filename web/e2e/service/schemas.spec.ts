import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { chooseValue, selectButton } from "../select";

// Schemas and kinds through the app: a question is answered with a decision (new or picked), and a crystal with
// the built-in «Исследование» lists its own kinds and asks for its link with a picker in the record form.

const submitted = (page: Page) =>
  page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/v1/submit"));

/** The owner's session cookie, granted to a same-origin request; page.request shares the context cookies. */
async function owner(page: Page) {
  await page.waitForLoadState("networkidle");
  const session = await page.request.get("/api/v1/session", { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect((await session.json()).agent).toMatch(/^person:/);
}

async function write(page: Page, payload: Record<string, unknown>, crystal?: string) {
  await owner(page);
  const res = await page.request.post("/api/v1/submit", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      proposals: [{ target: "atom", payload: { ref: "@n", basis: "author", ...payload } }],
      links: [],
      ...(crystal ? { crystal } : {}),
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()).records[0].ref as string;
}

// a retry runs on the same service: names of its own
const LAB = `Лаборатория ${Date.now().toString(36)}`;
const MAST = `Мачта метеостанции ${Date.now().toString(36)}`;

const words = (label: string) => ({ label: { ru: label }, summary_plain: { ru: label } });

test("an open question is answered by a new decision and by a picked one", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await page.goto("./");
  const first = await write(page, { kind: "question", ...words("Какой клей для фасада?") });
  const second = await write(page, { kind: "question", ...words("Нужен ли второй слой?") });
  const existing = await write(page, { kind: "decision", ...words("Второй слой не нужен") });

  // «Ответить» → «Новое решение»: the form of a decision with the link already set
  await page.goto(`./atom/${first}`);
  await expect(page.locator(".tw-state[data-state=open]")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("ru-question-open.png") });
  await page.getByRole("button", { name: "Ответить" }).click();
  await page.getByRole("menuitem", { name: "Новое решение" }).click();
  await expect(page).toHaveURL(/\/new\?.*answers=/);
  const link = page.locator(".prop").filter({ hasText: "отвечает на" });
  await expect(link.locator(".pill")).toContainText("Какой клей для фасада?");
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Клей на полиуретане");
  const sent = submitted(page);
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  const reply = await sent;
  expect(reply.status()).toBe(200);
  const body = reply.request().postDataJSON();
  expect(body.links).toContainEqual(expect.objectContaining({ rel: "answers", dst: first }));
  await page.goto(`./atom/${first}`);
  await expect(page.locator(".tw-state[data-state=closed]")).toContainText("Клей на полиуретане");
  await expect(page.getByRole("button", { name: "Ответить" })).toHaveCount(0);

  // «Ответить» → «Выбрать решение»: the record picker writes the link alone
  await page.goto(`./atom/${second}`);
  await page.getByRole("button", { name: "Ответить" }).click();
  await page.getByRole("menuitem", { name: "Выбрать решение" }).click();
  const dialog = page.getByRole("dialog", { name: "Выбрать решение" });
  await dialog.getByRole("combobox").fill("Второй слой");
  await dialog.getByRole("option", { name: "Второй слой не нужен" }).click();
  await page.screenshot({ path: testInfo.outputPath("ru-question-pick.png") });
  const linked = submitted(page);
  await dialog.getByRole("button", { name: "Ответить" }).click();
  expect((await linked).status()).toBe(200);
  await expect(page.locator(".tw-state[data-state=closed]")).toContainText("Второй слой не нужен");
  const links = await (await page.request.get(`/api/v1/records/${second}/links`)).json();
  expect(links).toContainEqual(expect.objectContaining({ rel: "answers", direction: "in" }));
  expect(existing).toBeTruthy();
});

test("a crystal with «Исследование» shows its own kinds and asks for its link", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.goto("./");
  await owner(page);
  const made = await page.request.post("/api/v1/crystals", {
    headers: { Origin: new URL(page.url()).origin },
    data: { name: LAB },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const lab = (await made.json()).id as string;

  // the wizard of the crystal: «Исследование» joins its kinds
  await page
    .getByRole("navigation", { name: "Разделы" })
    .getByRole("button", { name: /Профиль$/ })
    .click();
  const settings = page.getByRole("dialog", { name: "Настройки" });
  await settings.getByRole("button", { name: "Кристаллы", exact: true }).click();
  const row = settings.locator(".cryrow__item").filter({ hasText: LAB });
  await row.getByRole("button", { name: "Онтология кристалла" }).click();
  const wizard = settings.getByRole("region", { name: "Онтология кристалла" });
  await chooseValue(page, selectButton(wizard, "Источник онтологии"), "research");
  await wizard.getByRole("button", { name: "Посмотреть изменения" }).click();
  await wizard.getByRole("button", { name: "Подтвердить и применить" }).click();
  await expect(wizard).toHaveCount(0);
  await expect(settings.getByRole("alert")).toHaveCount(0);

  // «Виды записей» of this crystal lists its own kinds, in Russian
  await row.getByRole("button", { name: "Виды записей" }).click();
  const kinds = page.getByRole("dialog", { name: /Виды записей/ });
  await expect(kinds.getByText("Гипотеза", { exact: true })).toBeVisible();
  await expect(kinds.getByText("Опыт", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("ru-lab-kinds.png") });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  const hypothesis = await write(page, { kind: "hypothesis", ...words("Клей держит на морозе") }, lab);
  await page.goto(`./new?kind=experiment&crystal=${lab}`);
  const picker = page.locator(".prop").filter({ hasText: "проверяет" });
  await expect(picker).toBeVisible();
  await picker.getByRole("combobox").fill("Клей держит");
  await page.getByRole("option", { name: "Клей держит на морозе" }).click();
  // the empty list closes after a pick: the next field is reachable with nothing pressed
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Опыт при −20 °C");
  await page.screenshot({ path: testInfo.outputPath("ru-experiment-link.png") });
  const sent = submitted(page);
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  const reply = await sent;
  expect(reply.status(), await reply.text()).toBe(200);
  expect(reply.request().postDataJSON().links).toContainEqual(
    expect.objectContaining({ rel: "tests_hypothesis", dst: hypothesis }),
  );
  const experiment = (await reply.json()).records[0].ref as string;
  // the kind's own name on the record page and in the list over every crystal
  await page.goto(`./atom/${experiment}`);
  await expect(page.getByRole("main")).toContainText("Опыт");
  await page.goto("./records?target=atom&kind=experiment");
  await expect(page.locator("main .recfilters .uifilter__chip")).toHaveText(/Опыт/);
});

test("a deviation departs from a PDF: «Было» is one document record of the file", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.goto("./");
  await owner(page);
  // a PDF of its own name and content per run (a file with known content keeps the name it already has): a document
  // needs no page or quote, unlike a note citing a PDF
  const name = `mast-${Date.now().toString(36)}.pdf`;
  const buffer = Buffer.concat([readFileSync("src/mocks/fixtures/manual.pdf"), Buffer.from(`\n% ${name}\n`)]);
  const uploaded = await page.request.post("/api/v1/objects", {
    headers: { Origin: new URL(page.url()).origin },
    multipart: {
      file: { name, mimeType: "application/pdf", buffer },
    },
  });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const id = ((await uploaded.json()).id as string).replace(/^obj:/, "");
  const about = await write(page, { kind: "note", ...words(MAST) });

  const deviate = async (decided: string) => {
    await page.goto(`./object/${id}`);
    await page.getByRole("button", { name: "Записать отклонение" }).click();
    await expect(page).toHaveURL(/kind=deviation/);
    await expect(page.locator(".tw-form__chip").first()).toContainText(name);
    await page.getByLabel("Не прошло", { exact: true }).fill("Чертёж не учёл слабый грунт.");
    await page.getByLabel("Решили", { exact: true }).fill(decided);
    await page.getByLabel("К чему относится", { exact: true }).fill("Мачта метео");
    await page.getByRole("option", { name: MAST }).click();
    const sent = submitted(page);
    await page.getByRole("main").getByRole("button", { name: "Запомнить" }).click();
    const reply = await sent;
    expect(reply.status(), await reply.text()).toBe(200);
    return {
      body: reply.request().postDataJSON(),
      records: (await reply.json()).records as { ref: string }[],
    };
  };

  const first = await deviate("Ставим мачту на бетонное основание.");
  await page.screenshot({ path: testInfo.outputPath("ru-deviation-from-file.png") });
  // the file stands behind a «документ» record with its name; the deviation supersedes that record
  const [was, deviation] = first.body.proposals;
  expect(was.payload.kind).toBe("document");
  expect(was.payload.sources[0].object).toBe(`obj:${id}`);
  expect(was.payload.body).toBeUndefined();
  expect(first.body.links).toContainEqual(
    expect.objectContaining({ rel: "supersedes", dst: was.payload.ref }),
  );
  expect(deviation.payload.about).toEqual([about]);
  const record = first.records[0]?.ref;
  // a document is never superseded: it stays verified, and «Было» of the deviation leads to it
  const doc = await (await page.request.get(`/api/v1/records/${record}`)).json();
  expect(doc.status).not.toBe("superseded");

  // a second deviation from the same file reuses that record: one file, one record
  const second = await deviate("Ставим мачту на сваи.");
  expect(second.body.proposals.map((p: { payload: { kind: string } }) => p.payload.kind)).toEqual([
    "deviation",
  ]);
  expect(second.body.links).toContainEqual(expect.objectContaining({ rel: "supersedes", dst: record }));
});

test("own kinds go into a crystal: «Добавить в кристалл» opens the wizard on the library", async ({
  page,
}) => {
  await page.goto("./kinds");
  await page.getByRole("link", { name: "Настроить шаблоны" }).click();
  await page.getByRole("button", { name: "Добавить в кристалл" }).click();
  const settings = page.getByRole("dialog", { name: "Настройки" });
  const source = selectButton(settings, "Источник онтологии");
  await expect(source).toHaveAccessibleName(/^Установленная библиотека заготовок/);
});
