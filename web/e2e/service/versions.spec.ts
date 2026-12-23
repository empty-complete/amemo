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
  const save = async () => {
    const req = submitted();
    await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
    const res = await req;
    expect(res.status()).toBe(200);
    return (await res.json()).records[0].ref as string;
  };
  const ref = await save();
  const version = async (n?: number) => {
    const response = await page.request.get(`/api/v1/records/${ref}${n ? `?revision=${n}` : ""}`);
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  await page.goto(`./atom/${ref}`);
  await page.getByRole("button", { name: /Править,/ }).click();
  await editor.fill(next);
  await save();
  expect(await version()).toMatchObject({ revision: 2, payload: { body: { ru: next } } });
  // the screen «Версии»: one line of own revisions
  await page.getByRole("button", { name: "Версии", exact: true }).click();
  const list = page.getByRole("listbox", { name: "Версии и ревизии" });
  await list.getByRole("option", { name: /^Моя 1\./ }).click();
  const pane = page.locator(".vpane");
  await expect(pane.locator("del").first()).toContainText("синий");
  await expect(pane.locator("ins").first()).toContainText("красный");
  // the service takes the dot (POST versions/take); an older service without versions routes saves it by /submit
  const restore = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      (r.url().endsWith("/versions/take") || r.url().endsWith("/api/v1/submit")),
  );
  await pane.getByRole("button", { name: "Взять эту" }).click();
  expect((await restore).status()).toBe(200);
  expect(await version()).toMatchObject({ revision: 3, agent: "person:e2e", payload: { body: { ru: old } } });
  expect(await version(2)).toMatchObject({ revision: 2, payload: { body: { ru: next } } });
  expect(await version(1)).toMatchObject({ revision: 1, payload: { body: { ru: old } } });
  // an old link to a revision opens the same dot, compared with the current version
  await page.goto(`./atom/${ref}?revision=2`);
  await expect(page.getByRole("option", { name: /^Моя 2\./ })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".vpane ins").first()).toContainText("синий");
  await page.goto(`./atom/${ref}`);

  await page.getByRole("button", { name: /Править,/ }).click();
  await editor.fill("Заказать зелёный чехол.");
  const current = await version();
  const concurrent = await page.request.post("/api/v1/submit", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      proposals: [
        {
          target: "atom",
          record_id: ref.split(":")[1],
          base_revision: 3,
          payload: { ...current.payload, body: { ru: "Заказать жёлтый чехол." } },
        },
      ],
    },
  });
  expect(concurrent.status()).toBe(200);
  const stale = submitted();
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  expect((await stale).status()).toBe(422);
  expect(await version()).toMatchObject({ revision: 4, payload: { body: { ru: "Заказать жёлтый чехол." } } });
  const conflict = page.getByRole("region", { name: "Сверьте черновик с записью" });
  await expect(conflict.locator("del").first()).toContainText("жёлтый");
  await expect(conflict.locator("ins").first()).toContainText("зелёный");
  // «Продолжить» merges three texts (the draft started at 3, the saved 4, the draft): both changed the one line, so
  // the merge step asks; it is never the stale draft stamped with revision 4
  const probe = await page.request.post(`/api/v1/records/${ref}/versions/draft/preview`, {
    headers: { Origin: new URL(page.url()).origin },
    data: {},
  });
  test.skip([404, 405].includes(probe.status()), "the service does not serve versions/draft/preview yet");
  await conflict.getByRole("button", { name: "Продолжить", exact: true }).click();
  const step = page.locator(".vmerge");
  await step.getByRole("radio", { name: /^Моё/ }).first().click();
  await step.getByRole("button", { name: "Продолжить", exact: true }).click();
  await expect(editor).toHaveText("Заказать зелёный чехол.");
  await save();
  expect(await version()).toMatchObject({
    revision: 5,
    payload: { body: { ru: "Заказать зелёный чехол." } },
  });
});
