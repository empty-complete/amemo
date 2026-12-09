import { expect, test } from "@playwright/test";

test("create a subject by keyboard, save the note, and open its mentions from the saved note", async ({
  page,
}) => {
  const title = "Synthetic note about a tool";
  const body = "Still here after choosing a subject.";
  await page.goto("./new");
  await page.getByRole("textbox", { name: "Заголовок" }).fill(title);
  const editor = page.getByRole("textbox", { name: "Текст записи" });
  await editor.fill(body);
  const picker = page.getByRole("combobox", { name: "О чём" });
  await picker.fill("InchTools");
  await expect(page.getByRole("option", { name: /Создать объект/ })).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Создать объект" });
  await expect(dialog.getByRole("textbox", { name: "Название" })).toHaveValue("InchTools");
  // the kind of the new object — the shared kind picker, limited to object kinds (project, document, …)
  const kind = dialog.getByRole("group", { name: "Класс объекта" });
  await kind.getByRole("button", { name: /Вид:/ }).click();
  await kind.getByRole("button", { name: /^проект/i }).click();
  await page.context().clearCookies();
  const submitted = () => page.waitForResponse((response) => response.url().endsWith("/api/v1/submit"));
  const entityRequest = submitted();
  await dialog.getByRole("button", { name: "Создать и добавить" }).press("Enter");
  const entityResponse = await entityRequest;
  expect(entityResponse.status()).toBe(200);
  const [{ ref: entity }] = (await entityResponse.json()).records;
  const record = async (ref: string) => (await page.request.get(`/api/v1/records/${ref}`)).json();
  const object = await record(entity);
  expect(entity).toMatch(/^atm:/);
  expect(object).toMatchObject({
    target: "atom",
    agent: expect.stringMatching(/^person:/),
    payload: { kind: "project", label: { en: "InchTools" } },
  });
  await expect(dialog).toHaveCount(0);
  await expect(picker).toBeFocused();
  await expect(picker).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Убрать InchTools" })).toBeVisible();
  await expect(editor).toHaveText(body);
  const noteRequest = submitted();
  await page.getByRole("main").getByRole("button", { name: "Записать" }).click();
  const noteResponse = await noteRequest;
  expect(noteResponse.status()).toBe(200);
  const [{ ref: note }] = (await noteResponse.json()).records;
  expect(await record(note)).toMatchObject({
    agent: object.agent,
    payload: { about: [entity], label: { en: title }, body: { en: body } },
  });
  await page.goto(`./atom/${note}`);
  await page.getByRole("link", { name: "InchTools", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "InchTools" })).toBeVisible();
  // an object is an atom: its page lists the records about it in the «Упоминания» section
  const mentions = page.getByRole("region", { name: "Упоминания" });
  await expect(mentions.getByRole("link", { name: new RegExp(title) })).toBeVisible();
  await page.goto("./new");
  await picker.fill("InchTools");
  await page.getByRole("option", { name: "InchTools", exact: true }).click();
  await picker.press("Tab");
  await expect(page.getByRole("button", { name: "Убрать InchTools" })).toBeVisible();
  await expect(dialog).toHaveCount(0);
});
