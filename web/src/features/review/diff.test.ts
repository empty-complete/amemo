import { fieldDiff, wordDiff } from "./diff";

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
