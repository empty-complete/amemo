import type { Template } from "../write/proposal";
import { personKinds, sentence } from "./shown";

const kind = (code: string, pack: string, records: number | undefined, editable = false): Template => ({
  code,
  pack,
  label: { ru: code },
  target: "atom",
  applies_to: code,
  description: null,
  family: "work",
  form: [],
  body: "wanted",
  widgets: [],
  editable,
  records,
});

test("kind names are written in sentence case whatever the pack wrote", () => {
  expect(sentence("расчёт", "ru")).toBe("Расчёт");
  expect(sentence("Заметка", "ru")).toBe("Заметка");
  expect(sentence("field reading", "en")).toBe("Field reading");
  expect(sentence("", "ru")).toBe("");
});

test("pack kinds without records are hidden; notes, own kinds and kinds in use stay", () => {
  const all = [
    kind("note", "core", 0),
    kind("decision", "core", 0),
    kind("calculation", "ksg-facade", 0),
    kind("norm", "ksg-facade", 4),
    kind("field_reading", "mine", 0, true),
    kind("fact", "core", undefined),
  ];
  expect(personKinds(all).map((x) => x.code)).toEqual(["note", "norm", "field_reading", "fact"]);
});

test("preset object kinds (project, person, …) stay in the list even without records", () => {
  const project = { ...kind("project", "core", 0), family: "object" as const };
  expect(personKinds([kind("decision", "core", 0), project]).map((x) => x.code)).toEqual(["project"]);
});
