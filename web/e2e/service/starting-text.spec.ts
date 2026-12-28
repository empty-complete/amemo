import { expect, test } from "@playwright/test";

const START = "## Что видно\n\n## Что сделать";

test("a kind with a starting text: left untouched it makes no record, a typed one is saved with it", async ({
  page,
}) => {
  await page.goto("./");
  await page.evaluate(() => fetch("/api/v1/session"));
  const kept = await page.request.put("/api/v1/packs/mine/templates/mast_round", {
    data: {
      target: "atom",
      family: "source",
      label: { en: "Mast round", ru: "Обход мачты" },
      body: "wanted",
      form: [],
      widgets: [],
      start: { ru: START },
    },
  });
  expect(kept.ok()).toBe(true);
  const count = async () =>
    (await (await page.request.get("/api/v1/records?target=atom&kind=mast_round")).json()).total as number;
  const before = await count();
  let sent = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/v1/submit")) sent++;
  });
  const title = page.getByRole("textbox", { name: "Заголовок" });
  const body = page.getByRole("textbox", { name: "Текст записи" });

  await page.goto("./new?kind=mast_round");
  await expect(body).toContainText("Что видно");
  await expect(body).toContainText("Что сделать");
  await title.press("Escape");
  await expect(title).toHaveCount(0);
  const drafts = () =>
    page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("amemo.draft:new:")));
  expect(await drafts()).toEqual([]);
  expect({ sent, count: await count() }).toEqual({ sent: 0, count: before });

  await page.goto("./new?kind=mast_round");
  await expect(body).toContainText("Что сделать");
  await body.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Заменить верхний трос");
  const submitted = page.waitForResponse((response) => response.url().endsWith("/api/v1/submit"));
  await page.getByRole("main").getByRole("button", { name: "Готово" }).click();
  const response = await submitted;
  expect(response.status()).toBe(200);
  const [{ ref }] = (await response.json()).records;
  const { payload } = await (await page.request.get(`/api/v1/records/${ref}`)).json();
  expect(payload.kind).toBe("mast_round");
  // the name is of the typed words, not of the first line its kind has put in
  expect(Object.values(payload.label)).toContain("Заменить верхний трос");
  expect(Object.values(payload.body)).toContain(`${START}\nЗаменить верхний трос`);
  expect(await count()).toBe(before + 1);
});
