import { expect, test } from "@playwright/test";
import { chooseValue } from "../select";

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
  await page.getByRole("button", { name: "История", exact: true }).click();
  await page.getByRole("button", { name: "Сравнить с текущей" }).click();
  await expect(page.locator(".hist del")).toContainText("красный");
  await expect(page.locator(".hist ins")).toContainText("синий");
  const restore = submitted();
  await page.getByRole("button", { name: "Вернуть эту ревизию" }).click();
  expect((await restore).status()).toBe(200);
  expect(await version()).toMatchObject({ revision: 3, agent: "person:e2e", payload: { body: { ru: old } } });
  expect(await version(2)).toMatchObject({ revision: 2, payload: { body: { ru: next } } });
  expect(await version(1)).toMatchObject({ revision: 1, payload: { body: { ru: old } } });
  await chooseValue(page, page.getByRole("button", { name: /Из версии 1 в/ }), "2");
  await expect(page.locator(".hist ins")).toContainText("синий");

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
  await conflict.getByRole("button", { name: "Продолжить с этими изменениями" }).click();
  await expect(editor).toHaveText("Заказать зелёный чехол.");
  await save();
  expect(await version()).toMatchObject({
    revision: 5,
    payload: { body: { ru: "Заказать зелёный чехол." } },
  });
});
