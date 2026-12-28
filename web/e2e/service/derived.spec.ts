import {
  type APIRequestContext,
  expect as baseExpect,
  type Page,
  request as pwRequest,
  test,
} from "@playwright/test";
import { tick } from "../check";
import { ofParts, relation } from "./parts";

// the shared machine can be heavily loaded: assertions wait longer than the 5 s default
const expect = baseExpect.configure({ timeout: 20_000 });

// Split and named group journeys against the real service. The spec writes its own synthetic records through
// /submit as the signed-in owner (cookie of the page), so it runs on any base: the meteo sample or an empty one.
test.use({ reducedMotion: "reduce" });
test.describe.configure({ timeout: 180_000 });

const PARENT = "Проверить крепление. После испытания сравнить два покрытия.";

type Made = { parent: string; question: string; answer: string; note: string };

async function seed(page: Page, tag: string): Promise<Made> {
  await page.goto("./");
  await page.waitForLoadState("networkidle");
  // the session cookie of the owner (granted to same-origin requests) — page.request shares the context cookies
  const session = await page.request.get("/api/v1/session", { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect((await session.json()).agent).toBe("person:e2e");
  const atom = (ref: string, label: string, text: string) => ({
    target: "atom",
    payload: {
      ref: `@${ref}`,
      kind: "note",
      basis: "author",
      label: { ru: label },
      summary_plain: { ru: label },
      body: { ru: text },
    },
  });
  const res = await page.request.post("/api/v1/submit", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      client_key: `e2e:derived:${tag}`,
      proposals: [
        atom("parent", `Крепление ${tag}`, PARENT),
        atom("question", `Какое покрытие выбрать ${tag}`, "Какое покрытие выбрать?"),
        atom("answer", `Второе покрытие ${tag}`, "Второе покрытие держится дольше."),
        atom("note", `Наблюдение после дождя ${tag}`, "После дождя первое покрытие вздулось."),
        atom("bolt", `Болт крепления ${tag}`, "Болт держит крепление у опоры."),
        atom("price", `Цена покрытия ${tag}`, "Сколько стоит покрытие на метр?"),
      ],
      links: [
        { rel: "answers", src: "@answer", dst: "@question" },
        { rel: "refines", src: "@note", dst: "@question" },
        // a record with parts has the line «Состоит из», whose menu splits it and makes a group
        { rel: "part_of", src: "@bolt", dst: "@parent" },
        { rel: "part_of", src: "@price", dst: "@question" },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  const refs = (await res.json()).records.map((r: { ref: string }) => r.ref);
  return { parent: refs[0], question: refs[1], answer: refs[2], note: refs[3] };
}

async function more(page: Page, item: RegExp) {
  await ofParts(page, item);
  return page.getByRole("dialog");
}

test("split: preview exact fragments, apply, part and whole link each other, Back, undo keeps edits", async ({
  page,
}, info) => {
  const made = await seed(page, `s${Date.now()}`);
  await page.goto(`./atom/${made.parent}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const parts = relation(page, "Состоит из").getByRole("link");
  await expect(parts).toHaveCount(1);
  const dialog = await more(page, /Разделить на части/);
  const fragments = dialog.getByRole("list", { name: "Фрагменты исходного текста" });
  await expect(fragments.getByText("Проверить крепление.")).toBeVisible();
  // the label is a fragment of the record text too: keep only the two body sentences as parts
  const boxes = dialog.getByRole("checkbox", { name: "Включить эту часть" });
  const count = await boxes.count();
  for (let i = 0; i < count - 2; i++) await tick(boxes.nth(i), false);
  const last = dialog.getByRole("textbox", { name: `Часть ${count}` });
  await last.fill(`После испытания крепления сравнить два покрытия.`);
  await dialog.getByRole("button", { name: "Проверить" }).click();
  const preview = dialog.getByRole("region", { name: "Проверка перед разделением" });
  await expect(preview.getByText("После испытания крепления сравнить два покрытия.")).toBeVisible();
  await page.screenshot({ path: info.outputPath("split-preview.png") });
  await dialog.getByRole("button", { name: "Разделить" }).click();
  await expect(dialog.getByText(/Готово: 2 новые части/)).toBeVisible();
  const childLink = dialog.getByRole("link").first();
  const childName = (await childLink.textContent()) ?? "";
  await childLink.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(childName);
  await expect(relation(page, "Входит в").getByRole("link", { name: /^Крепление/ })).toBeVisible();
  await page.screenshot({ path: info.outputPath("split-child.png") });
  await page.goBack();
  await expect(parts).toHaveCount(3);
  // the owner edits a child after the split; the undo report surfaces that edit
  const child = await page.request.get(`/api/v1/records/${made.parent}/derived`);
  const op = (await child.json()).as_parent[0];
  const edited = op.children[0].ref;
  const rec = await (await page.request.get(`/api/v1/records/${edited}`)).json();
  const edit = await page.request.post("/api/v1/submit", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      proposals: [
        {
          target: "atom",
          record_id: edited.slice(4),
          base_revision: rec.revision,
          // split children carry no summary_plain; the ordinary edit check wants one for a note
          payload: {
            ...rec.payload,
            summary_plain: { ru: "Проверить крепление дважды" },
            body: { ru: "Проверить крепление дважды." },
          },
        },
      ],
      links: [],
    },
  });
  expect(edit.status(), await edit.text()).toBe(200);
  await page.reload();
  await expect(parts).toHaveCount(3);
  await ofParts(page, /Отменить разделение/);
  const toast = page.getByText(/^Разделение отменено: 2 части/);
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("Правки после разделения остаются в истории");
  await expect(parts).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("split-undone.png") });
});

test("server refuses: the model gets 403 and a stale revision gets 409 in the card", async ({
  page,
  baseURL,
}) => {
  const made = await seed(page, `r${Date.now()}`);
  const origin = new URL(baseURL as string).origin;
  const model: APIRequestContext = await pwRequest.newContext({ baseURL: origin });
  const card = await (await page.request.get(`/api/v1/records/${made.parent}/derived`)).json();
  for (const [path, data] of [
    [
      `/api/v1/records/${made.parent}/split`,
      {
        parts: [
          { start: 0, end: 5 },
          { start: 6, end: 9 },
        ],
        revision: card.revision,
      },
    ],
    ["/api/v1/molecules", { name: "x", rationale: "y", members: [made.question, made.answer] }],
  ] as const) {
    const denied = await model.post(path, {
      headers: { Origin: origin, "X-Amemo-Agent": "person:e2e" },
      data: { ...data, agent: "person:e2e" },
    });
    expect(denied.status()).toBe(403);
    expect((await denied.json()).code).toBe("forbidden");
  }
  await model.dispose();

  await page.goto(`./atom/${made.parent}`);
  const dialog = await more(page, /Разделить на части/);
  await dialog.getByRole("button", { name: "Проверить" }).click();
  await expect(dialog.getByRole("button", { name: "Разделить" })).toBeVisible();
  const rec = await (await page.request.get(`/api/v1/records/${made.parent}`)).json();
  const edit = await page.request.post("/api/v1/submit", {
    headers: { Origin: origin },
    data: {
      proposals: [
        {
          target: "atom",
          record_id: made.parent.slice(4),
          base_revision: rec.revision,
          payload: { ...rec.payload, body: { ru: `${PARENT} Ещё одно.` } },
        },
      ],
      links: [],
    },
  });
  expect(edit.status()).toBe(200);
  await dialog.getByRole("button", { name: "Разделить" }).click();
  await expect(dialog.getByText(/Запись изменилась. Откройте разделение заново/)).toBeVisible();
  const after = await (await page.request.get(`/api/v1/records/${made.parent}/derived`)).json();
  expect(after.as_parent).toEqual([]);
});

for (const lang of ["ru", "en"] as const) {
  test(`group (${lang}${lang === "en" ? ", narrow" : ""}): create from linked records, reasoning, map link and Back, stale version, dissolve and restore`, async ({
    page,
  }, info) => {
    const en = lang === "en";
    await page.addInitScript((l) => localStorage.setItem("amemo.locale", l), lang);
    if (en) await page.setViewportSize({ width: 390, height: 844 });
    const made = await seed(page, `g${lang}${Date.now()}`);
    await page.goto(`./atom/${made.question}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const dialog = await more(page, en ? /Make a group/ : /Собрать группу/);
    await dialog.getByRole("textbox", { name: en ? "Name" : "Название" }).fill(en ? "Coating" : "Покрытие");
    await dialog.getByRole("textbox", { name: en ? "Why together" : "Почему вместе" }).fill("Q + A");
    await tick(dialog.getByRole("checkbox", { name: /Второе покрытие/ }));
    await dialog.getByRole("button", { name: en ? "Create group" : "Создать группу" }).click();
    const group = page.getByRole("dialog", { name: en ? "Coating" : "Покрытие" });
    await expect(group).toContainText("Q + A");
    await expect(group).toContainText(en ? "answers" : "отвечает на");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`group-${lang}.png`) });
    // a stale version from another tab: the dialog explains and shows the new state
    const mapLink = group.getByRole("link", { name: en ? "Show on map" : "Показать на карте" });
    const id = new URL((await mapLink.getAttribute("href")) as string, page.url()).searchParams.get(
      "molecule",
    );
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const origin = new URL(page.url()).origin;
    const bumped = await page.request.post(`/api/v1/molecules/${id}/members/add`, {
      headers: { Origin: origin },
      data: { ref: made.note, version: 1, reason: "other tab" },
    });
    expect(bumped.status(), await bumped.text()).toBe(200);
    await group.getByRole("textbox", { name: en ? /Reason/ : /Причина/ }).fill("done");
    await group.getByRole("button", { name: en ? "Dissolve group" : "Распустить группу" }).click();
    await expect(group).toContainText(en ? /The group changed/ : /Группа изменилась/);
    await group.getByRole("button", { name: en ? "Dissolve group" : "Распустить группу" }).click();
    await expect(group).toContainText(en ? /dissolved/ : /распущена/);
    await group.getByRole("textbox", { name: en ? /Reason/ : /Причина/ }).fill("needed again");
    await group.getByRole("button", { name: en ? "Restore group" : "Восстановить группу" }).click();
    await expect(
      group.getByRole("button", { name: en ? "Dissolve group" : "Распустить группу" }),
    ).toBeVisible();
    await group.getByRole("button", { name: en ? "Close" : "Закрыть" }).click();
    // the group has its row in the same menu
    await ofParts(page, en ? /^Coating$/ : /^Покрытие$/);
    await expect(group).toContainText(en ? "3 records" : "3 записи");
    const before = page.url();
    await group.getByRole("link", { name: en ? "Show on map" : "Показать на карте" }).click();
    await expect(page).toHaveURL(/molecule=/);
    expect(new URL(page.url()).searchParams.get("center")).toBe(made.question);
    await page.goBack();
    await expect(page).toHaveURL(before);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
}
