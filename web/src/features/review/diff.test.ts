import { fieldDiff, fromServiceChanges, paragraphs, readable, wordDiff } from "./diff";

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

test("a changed quote of the same source is listed, both items in full", () => {
  const r = fieldDiff(
    { sources: [{ object: "obj:1", quote: "6 мм", selectors: [{ type: "page", value: "12" }] }] },
    { sources: [{ object: "obj:1", quote: "8 мм", selectors: [{ type: "page", value: "12" }] }] },
  );
  expect(r).toHaveLength(1);
  expect(r[0]?.removed?.[0]).toContain("6 мм");
  expect(r[0]?.added?.[0]).toContain("8 мм");
  expect(r[0]?.added?.[0]).toContain("12");
});

test("a labelled value that changes only its amount is listed with amount and unit", () => {
  const v = (amount: number) => ({
    content: { values: [{ property: "thickness", label: { ru: "Толщина" }, amount, unit: "mm" }] },
  });
  const r = fieldDiff(v(6), v(8));
  expect(r).toHaveLength(1);
  const text = r[0]?.pieces.map((p) => p.text).join("") ?? "";
  expect(text).toContain("Толщина");
  expect(text).toContain("mm");
  expect(r[0]?.pieces.some((p) => p.op === "add" && p.text.includes("8"))).toBe(true);
});

test("what leaves is printed in full: a source with its quote and file, a value with amount and unit", () => {
  const src = readable([{ object: "obj:111", quote: "Не менее 6 мм", identifier: "ГОСТ 111" }]);
  expect(src).toContain("obj:111");
  expect(src).toContain("Не менее 6 мм");
  expect(src).toContain("ГОСТ 111");
  const own = readable([{ property: "price", label: { ru: "Цена" }, value_text: "120 000" }]);
  expect(own).toBe("Цена: 120 000");
  const nested = readable({ values: [{ property: "t", label: { ru: "Толщина" }, amount: 6, unit: "mm" }] });
  expect(nested).toContain("Толщина: 6 mm");
  // no raw English key names in the words of a source
  expect(src).not.toMatch(/\bquote\b|\bidentifier\b/);
});
