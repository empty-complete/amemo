import type { Template } from "../write/proposal";
import { kindRows, plainMeaning, sentence } from "./shown";

const kind = (code: string, family: Template["family"] = "work", editable = false): Template => ({
  code,
  pack: editable ? "mine" : "core",
  label: { ru: code },
  target: "atom",
  applies_to: code,
  description: null,
  family,
  form: [],
  body: "wanted",
  widgets: [],
  editable,
});

test("kind names are written in sentence case whatever the pack wrote", () => {
  expect(sentence("расчёт", "ru")).toBe("Расчёт");
  expect(sentence("Заметка", "ru")).toBe("Заметка");
  expect(sentence("field reading", "en")).toBe("Field reading");
  expect(sentence("", "ru")).toBe("");
});

test("the pack's own code in brackets is not shown to a person", () => {
  expect(plainMeaning("Источник — сам автор (basis author).")).toBe("Источник — сам автор.");
  expect(plainMeaning("Величина (с единицей).")).toBe("Величина (с единицей).");
});

test("every kind stands in the list, «Заметка» first and the rest by name, whoever made it", () => {
  const all = [kind("note"), kind("project", "object"), kind("decision"), kind("zamer", "work", true)];
  const label = { note: "Заметка", project: "проект", decision: "решение", zamer: "Замер" };
  for (const x of all) x.label = { ru: label[x.code as keyof typeof label] };
  expect(kindRows(all, "ru").map((x) => x.name)).toEqual(["Заметка", "Замер", "Проект", "Решение"]);
  // a kind without a name is known by its code
  expect(kindRows([kind("x_ray"), { ...kind("fact"), label: {} }], "en").map((x) => x.name)).toEqual([
    "Fact",
    "X_ray",
  ]);
});
