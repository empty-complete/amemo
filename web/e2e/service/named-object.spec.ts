import { expect, type Page, test } from "@playwright/test";
import { relation } from "./parts";

const submitted = (page: Page) =>
  page.waitForResponse((response) => response.url().endsWith("/api/v1/submit"));
const ready = (page: Page) => page.getByRole("main").getByRole("button", { name: "Готово" });

test("begin a missing record from «О чём» by keyboard, save both, and find the note on its page", async ({
  page,
}) => {
  // two texts, each with its time to undo
  test.setTimeout(90_000);
  const title = "Synthetic note about a tool";
  const body = "Still here after choosing a subject.";
  await page.goto("./new");
  await page.getByRole("textbox", { name: "Заголовок" }).fill(title);
  const editor = page.getByRole("textbox", { name: "Текст записи" });
  await editor.fill(body);
  const picker = page.getByRole("combobox", { name: "О чём" });
  await picker.fill("InchTools");
  await expect(page.getByRole("option", { name: "Новая запись: «InchTools»" })).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  // a browser opens it on a tab of its own
  const opened = page.context().waitForEvent("page");
  await page.keyboard.press("Enter");
  const other = await opened;
  await expect(other.getByRole("textbox", { name: "Заголовок" })).toHaveValue("InchTools");
  const waits = page.getByRole("button", { name: "«InchTools» ещё не записана" });
  await expect(waits).toBeVisible();
  await expect(picker).toHaveValue("");
  await expect(picker).toHaveAttribute("aria-expanded", "false");

  // it is an ordinary new record: any kind, and a text of its own
  await other.getByRole("button", { name: /Вид:/ }).click();
  await other.getByRole("button", { name: /^проект/i }).click();
  await expect(other.getByRole("button", { name: /Вид: проект/i })).toBeVisible();
  const objectResponse = submitted(other);
  await ready(other).click();
  const objectAnswer = await objectResponse;
  expect(objectAnswer.status()).toBe(200);
  const [{ ref: entity }] = (await objectAnswer.json()).records;
  const record = async (ref: string) => (await page.request.get(`/api/v1/records/${ref}`)).json();
  const object = await record(entity);
  expect(entity).toMatch(/^atm:/);
  expect(object).toMatchObject({
    target: "atom",
    agent: expect.stringMatching(/^person:/),
    payload: { kind: "project", label: { en: "InchTools" } },
  });
  await other.waitForURL(/\/atom\//);
  await other.close();

  // the field takes it by itself, and nothing else on the page has moved
  await expect(waits).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Убрать InchTools" })).toBeVisible();
  await expect(editor).toHaveText(body);
  const noteResponse = submitted(page);
  await ready(page).click();
  const noteAnswer = await noteResponse;
  expect(noteAnswer.status()).toBe(200);
  const [{ ref: note }] = (await noteAnswer.json()).records;
  expect(await record(note)).toMatchObject({
    agent: object.agent,
    payload: { about: [entity], label: { en: title }, body: { en: body } },
  });
  await page.goto(`./atom/${note}`);
  await page.getByRole("link", { name: "InchTools", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "InchTools" })).toBeVisible();
  // an object is an atom: its page has the records about it under their kind
  await expect(relation(page, "Заметки").getByRole("link", { name: title })).toBeVisible();

  // the next time it is there by its name, and nothing is begun
  await page.goto("./new");
  await picker.fill("InchTools");
  await page.getByRole("option", { name: "InchTools", exact: true }).click();
  await picker.press("Tab");
  await expect(page.getByRole("button", { name: "Убрать InchTools" })).toBeVisible();
  await expect(waits).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(1);
});
