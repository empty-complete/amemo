import { api } from "../api/client";
import type { operations } from "../api/schema";

type Asked = NonNullable<operations["find"]["parameters"]["query"]>;
const find = async (query: Asked) => (await api.GET("/find", { params: { query } })).data;

// the answers are checked against the contract by src/test/setup.ts
test("titles come before texts, a title that begins with the text before one that holds it", async () => {
  const found = await find({ q: "датчик" });
  expect(found?.records?.items.map((r) => r.label)).toEqual([
    "Датчик температуры Т-1",
    "Датчик влажности В-2",
    "Датчик давления Д-3",
    "Высота датчиков: не ниже 2 м",
    "Погрешность влажности В-2: ±2 %",
  ]);
  expect(found?.records?.more).toBe(true);
  expect((await find({ q: "метеостанция мс-1" }))?.exact).toBe("atm:0193b7c2-5e1a-7d40-9f2e-000000000001");
});

test("one letter finds records, documents and tags", async () => {
  const letter = await find({ q: "м", limit: 2 });
  expect(letter?.records).toMatchObject({ items: [{}, {}], more: true });
  expect(letter?.documents?.items[0]?.label).toBe("Метеостанции");
  expect(letter?.tags).toEqual({ items: ["метео"], more: false });
});

test("a word of the text comes with its place", async () => {
  const [record] = (await find({ q: "психром" }))?.records?.items ?? [];
  expect(record?.label).toBe("В-2 завышает влажность при обмерзании");
  const text = record?.place?.text ?? "";
  expect(record?.place?.marks.map(([from, to]) => text.slice(from, to))).toEqual(["психрометром"]);
});

test("a filter leaves out the tags, a filter without a text the documents too", async () => {
  expect(Object.keys((await find({ q: "мачт", tag: ["метео"] })) ?? {})).toEqual(["records", "documents"]);
  expect(Object.keys((await find({ tag: ["метео"] })) ?? {})).toEqual(["records"]);
});

test("nothing found is an empty answer; nothing asked and a fallen service are refusals", async () => {
  const none = { items: [], more: false };
  expect(await find({ q: "насосная" })).toEqual({ records: none, documents: none, tags: none });
  await expect(find({})).rejects.toMatchObject({ status: 400 });
  await expect(find({ q: "ошибка" })).rejects.toMatchObject({ status: 503 });
});
