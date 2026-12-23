import { fieldDiff, fromServiceChanges, paragraphs, wordDiff } from "./diff";

test("пословно: из частей собираются обе версии, добавленное помечено", () => {
  const a = "Хомуты верхний и средний.";
  const b = "Хомуты верхний, средний и нижний.";
  const d = wordDiff(a, b);
  expect(
    d
      .filter((p) => p.op !== "add")
      .map((p) => p.text)
      .join(""),
  ).toBe(a);
  expect(
    d
      .filter((p) => p.op !== "del")
      .map((p) => p.text)
      .join(""),
  ).toBe(b);
  expect(
    d
      .filter((p) => p.op === "add")
      .map((p) => p.text.trim())
      .join(" "),
  ).toContain("нижний");
  expect(d[0]).toEqual({ text: "Хомуты верхний", op: "same" });
});

test("по полям: только изменённые, заголовок раньше тела", () => {
  const r = fieldDiff(
    { label: { ru: "Проверить мачту" }, body: { ru: "раз" }, tags: ["зима"] },
    { label: { ru: "Проверить мачту после ветра" }, body: { ru: "раз" }, tags: ["зима"], ref: "@n0" },
  );
  expect(r.map((x) => x.field)).toEqual(["label"]);
  expect(r[0]?.pieces.at(-1)).toEqual({ text: " после ветра", op: "add" });
});

it("keeps complete text for long, unrelated passages without a quadratic matrix", () => {
  const a = "🙂 old ".repeat(12000);
  const b = "✨ new ".repeat(13000);
  const pieces = wordDiff(a, b);
  expect(
    pieces
      .filter((p) => p.op !== "add")
      .map((p) => p.text)
      .join(""),
  ).toBe(a);
  expect(
    pieces
      .filter((p) => p.op !== "del")
      .map((p) => p.text)
      .join(""),
  ).toBe(b);
});

test("a move between language slots is visible even if the spelling stays the same", () => {
  const change = fieldDiff({ body: { en: "Dylan" } }, { body: { ru: "Dylan" } });
  expect(change[0]?.pieces).toEqual([
    { op: "del", text: "en" },
    { op: "add", text: "ru" },
    { op: "same", text: ": Dylan" },
  ]);
});

test("lists are sets: what was added and taken away, never JSON", () => {
  const r = fieldDiff(
    { tags: ["ветер", "мачта"], sources: [{ object: "obj:1", locator: "с. 2" }] },
    {
      tags: ["ветер", "буря"],
      sources: [{ object: "obj:1", locator: "с. 2" }, { label: { ru: "Паспорт" } }],
    },
  );
  expect(r).toEqual([
    { field: "tags", pieces: [], added: ["буря"], removed: ["мачта"] },
    { field: "sources", pieces: [], added: ["Паспорт"], removed: [] },
  ]);
  expect(JSON.stringify(r)).not.toContain('{\\"');
});

test("an object value reads as key: value lines", () => {
  const r = fieldDiff({ properties: { толщина: "4 мм" } }, { properties: { толщина: "6 мм" } });
  expect(r[0]?.pieces.map((p) => p.text).join("")).not.toContain("{");
});

test("the service's changes: text is marked by words, sets come as chips", () => {
  const r = fromServiceChanges([
    { field: "text", slot: "ru", kind: "text", from: "6 мм", to: "8 мм", added: [], removed: [] },
    { field: "tags", slot: null, kind: "set", added: [{ label: "закалка" }], removed: [] },
  ]);
  expect(r[0]).toMatchObject({ field: "text", slot: "ru" });
  expect(r[0]?.pieces.some((p) => p.op === "add" && p.text.includes("8"))).toBe(true);
  expect(r[1]).toEqual({ field: "tags", slot: null, pieces: [], added: ["закалка"], removed: [] });
});

test("paragraphs: unchanged ones are marked so a run of them can fold", () => {
  const p = paragraphs(wordDiff("один\n\nдва\n\nтри", "один\n\nдва\n\nчетыре"));
  expect(p.map((x) => x.same)).toEqual([true, true, false]);
});
