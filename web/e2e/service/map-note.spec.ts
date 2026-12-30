import { expect, type Page, test } from "@playwright/test";

async function findRef(page: Page, query: string, prefix: string) {
  const search = await page.request.get("/api/v1/search", { params: { q: query } });
  expect(search.ok()).toBe(true);
  const { items } = await search.json();
  // an object is an atom of a preset kind: prefix "atm:" with an exact label picks it among other atoms
  const hit =
    items.find(
      (item: { ref: string; label?: string }) => item.ref.startsWith(prefix) && item.label === query,
    ) ?? items.find((item: { ref: string }) => item.ref.startsWith(prefix));
  expect(hit, query).toBeDefined();
  return hit.ref as string;
}

test("write a note about a record of the map and return to the same selection", async ({ page }) => {
  const source = await findRef(page, "Погрешность влажности", "atm:");
  await page.goto(`./?center=${encodeURIComponent(source)}`);
  const mapUrl = page.url();
  await expect(page.locator(".home canvas").first()).toBeVisible();
  await page.getByRole("application").press("ArrowRight");
  const card = page.getByRole("region", { name: "Выбранная запись" });
  const action = card.getByRole("link", { name: /заметк/i });
  await action.press("Enter");
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("about") === source && !url.searchParams.has("related"),
  );
  await page.getByRole("textbox", { name: "Название" }).fill("Связанная мысль о точности");
  await page.getByRole("textbox", { name: "Текст записи" }).fill("Сравнить показания при той же влажности.");
  const submitted = page.waitForResponse((response) => response.url().endsWith("/api/v1/submit"));
  await page.getByRole("main").getByRole("button", { name: "Готово" }).click();
  await expect(page).toHaveURL(mapUrl);
  await expect(action).toBeFocused();
  const response = await submitted;
  expect(response.status()).toBe(200);
  const [{ ref: note }] = (await response.json()).records;
  const record = await page.request.get(`/api/v1/records/${note}`);
  expect((await record.json()).payload.about).toEqual([source]);
  const links = await page.request.get(`/api/v1/records/${note}/links`);
  expect(await links.json()).toEqual([]);
  const graph = await page.request.get("/api/v1/graph", { params: { ref: source, depth: 1 } });
  expect((await graph.json()).edges).toContainEqual(
    expect.objectContaining({ src: note, dst: source, rel: "about" }),
  );
  await page.goto(`./?center=${encodeURIComponent(note)}`);
  await expect(page.locator(".home canvas").first()).toBeVisible();
  await page.getByRole("application").press("ArrowRight");
  await expect(card.getByRole("heading")).toHaveText("Связанная мысль о точности");
  await expect(card).not.toContainText("Проверено");
});

test("an object remains a subject and an atom is a subject too", async ({ page }) => {
  const object = await findRef(page, "Датчик температуры", "atm:");
  const source = await findRef(page, "Погрешность влажности", "atm:");
  await page.goto(`./?center=${encodeURIComponent(object)}`);
  await expect(page.locator(".home canvas").first()).toBeVisible();
  await page.getByRole("application").press("ArrowRight");
  const action = page
    .getByRole("region", { name: "Выбранная запись" })
    .getByRole("link", { name: /заметк/i });
  await action.press("Enter");
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("about") === object && !url.searchParams.has("related"),
  );
  await page.getByRole("textbox", { name: "Название" }).press("Escape");
  await expect(action).toBeFocused();

  await page.evaluate(
    ({ source, object }) => {
      localStorage.setItem(
        `amemo.draft:new:${source}`,
        JSON.stringify({
          kind: "note",
          target: "atom",
          label: "Старый черновик",
          body: "Моя прежняя запись",
          summary: "",
          extra: [],
          sources: [],
          values: { about: [object, source] },
        }),
      );
    },
    { source, object },
  );
  await page.goto(`./new?about=${encodeURIComponent(source)}`);
  await expect(page.getByRole("textbox", { name: "Текст записи" })).toHaveText("Моя прежняя запись");
  const submitted = page.waitForResponse((response) => response.url().endsWith("/api/v1/submit"));
  await page.getByRole("main").getByRole("button", { name: "Готово" }).click();
  const response = await submitted;
  expect(response.status()).toBe(200);
  const [{ ref: note }] = (await response.json()).records;
  const record = await page.request.get(`/api/v1/records/${note}`);
  // «о чём» — любая запись (objects-as-atoms): атом остаётся в поле, связь see_also вместо него не нужна
  expect((await record.json()).payload.about).toEqual([object, source]);
});
