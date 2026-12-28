import { expect, test } from "@playwright/test";

test("saving, comparing and restoring a thought keeps every version", async ({ page }) => {
  test.setTimeout(60_000);
  const old = "Заказать красный чехол.";
  const next = "Заказать синий чехол.";
  await page.goto("./new");
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Цвет чехла");
  const editor = page.getByRole("textbox", { name: "Текст записи" });
  await editor.fill(old);
  const submitted = () =>
    page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().endsWith("/api/v1/submit"),
    );
  /** end: «Записать» of a new record, «Готово» of a stored one. */
  const save = async (end = "Готово") => {
    const req = submitted();
    await page.getByRole("main").getByRole("button", { name: end, exact: true }).click();
    const res = await req;
    expect(res.status()).toBe(200);
    return (await res.json()).records[0].ref as string;
  };
  const ref = await save("Записать");
  const version = async (n?: number) => {
    const response = await page.request.get(`/api/v1/records/${ref}${n ? `?revision=${n}` : ""}`);
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  await page.goto(`./atom/${ref}`);
  await page.getByRole("button", { name: "Править", exact: true }).click();
  await editor.fill(next);
  await save();
  expect(await version()).toMatchObject({ revision: 2, payload: { body: { ru: next } } });
  // the versions stand beside the text, the newest first, and the column marks what the chosen one changed
  await page.getByRole("button", { name: /^2 версии/ }).click();
  const rows = page.getByRole("list", { name: "Версии, новые сверху" }).locator("[data-version]");
  const text = page.locator(".rec__text");
  await expect(rows).toHaveCount(2);
  await expect(text.locator("del").first()).toContainText("красный");
  await expect(text.locator("ins").first()).toContainText("синий");
  await rows.nth(1).click();
  await expect(text).toContainText(old);
  // the service takes the version (POST versions/take); an older service without versions routes saves it by /submit
  const restore = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      (r.url().endsWith("/versions/take") || r.url().endsWith("/api/v1/submit")),
  );
  await page.getByRole("button", { name: "Вернуть этот текст" }).click();
  expect((await restore).status()).toBe(200);
  expect(await version()).toMatchObject({ revision: 3, agent: "person:e2e", payload: { body: { ru: old } } });
  expect(await version(2)).toMatchObject({ revision: 2, payload: { body: { ru: next } } });
  expect(await version(1)).toMatchObject({ revision: 1, payload: { body: { ru: old } } });
  // an old link to a revision opens the same version with its own changes
  await page.goto(`./atom/${ref}?revision=2`);
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(text.locator("ins").first()).toContainText("синий");
  await page.goto(`./atom/${ref}`);

  await page.getByRole("button", { name: "Править", exact: true }).click();
  await editor.fill("Заказать зелёный чехол.");
  /** Another save of the record while its editor is open here. */
  const meanwhile = async (body: string) => {
    const current = await version();
    const concurrent = await page.request.post("/api/v1/submit", {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        proposals: [
          {
            target: "atom",
            record_id: ref.split(":")[1],
            base_revision: current.revision,
            payload: { ...current.payload, body: { ru: body } },
          },
        ],
      },
    });
    expect(concurrent.status()).toBe(200);
  };
  await meanwhile("Заказать жёлтый чехол.");
  // both changed the one line: the comparison opens in the same press, and nothing is written
  await page.getByRole("main").getByRole("button", { name: "Готово", exact: true }).click();
  const conflict = page.getByRole("region", { name: "Сверьте черновик с записью" });
  await expect(conflict.locator("del").first()).toContainText("жёлтый");
  await expect(conflict.locator("ins").first()).toContainText("зелёный");
  expect(await version()).toMatchObject({ revision: 4, payload: { body: { ru: "Заказать жёлтый чехол." } } });
  // «Продолжить» merges three texts (the draft started at 3, the saved 4, the draft): both changed the one line, so
  // the merge step asks; it is never the stale draft stamped with revision 4
  await conflict.getByRole("button", { name: "Продолжить", exact: true }).click();
  const step = page.locator(".vmerge");
  // the label of a choice lies over its radio (react-aria): click the radio itself, as ui-review does
  await step.getByRole("radio", { name: /^Моё/ }).first().click({ force: true });
  await step.getByRole("button", { name: "Продолжить", exact: true }).click();
  await expect(editor).toHaveText("Заказать зелёный чехол.");
  await save();
  expect(await version()).toMatchObject({
    revision: 5,
    payload: { body: { ru: "Заказать зелёный чехол." } },
  });

  // the title here, the text by another: no place is disputed, and one press writes both (spec-27 live-5)
  await page.goto(`./atom/${ref}`);
  await page.getByRole("button", { name: "Править", exact: true }).click();
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Цвет нового чехла");
  await meanwhile("Заказать белый чехол.");
  await save();
  expect(await version()).toMatchObject({
    revision: 7,
    payload: { label: { ru: "Цвет нового чехла" }, body: { ru: "Заказать белый чехол." } },
  });
});

test("a typed text outlives its window, and is written once", async ({ page, context }) => {
  test.setTimeout(60_000);
  await page.goto("./new");
  await page.getByRole("textbox", { name: "Заголовок" }).fill("Крышка бака");
  await page.getByRole("textbox", { name: "Текст записи" }).fill("Проверить зимой.");
  const made = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/api/v1/submit"),
  );
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  const ref = (await (await made).json()).records[0].ref as string;
  let tab = page;
  const saved = async () => (await tab.request.get(`/api/v1/records/${ref}`)).json();
  // the window goes over the open editor, then within the time to undo: there the packet goes with it, and again at
  // the next start, under the same key
  for (const [revision, ended] of [
    [2, false],
    [3, true],
  ] as const) {
    const title = `Крышка бака, осмотр ${revision}`;
    await tab.goto(`./atom/${ref}`);
    await tab.getByRole("button", { name: "Править", exact: true }).click();
    await tab.getByRole("textbox", { name: "Заголовок" }).fill(title);
    if (ended) await tab.getByRole("button", { name: "Готово", exact: true }).click();
    await tab.close();
    tab = await context.newPage();
    await tab.goto("./records");
    const version = { revision, payload: { label: { ru: title }, body: { ru: "Проверить зимой." } } };
    await expect.poll(saved, { timeout: 20_000 }).toMatchObject(version);
    await tab.goto(`./atom/${ref}`);
    await expect(tab.getByRole("heading", { level: 1, name: title })).toBeVisible();
    const left = () => tab.evaluate(() => Object.keys(localStorage).filter((k) => /draft:edit/.test(k)));
    await expect.poll(left).toEqual([]);
    expect(await saved()).toMatchObject(version);
  }
});
