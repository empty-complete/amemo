import i18n from "i18next";
import type { components } from "../../api/schema";
import { kindGroupOf, kindGroups, kindRows } from "./kindGroups";

const vocab: components["schemas"]["VocabEntry"][] = [
  { code: "fact", label: { ru: "факт", en: "fact" }, pack: "core" },
  { code: "artifact", label: { ru: "изделие", en: "product" }, pack: "core" },
  {
    code: "meteo_item",
    label: { ru: "Изделие", en: "station part" },
    pack: "meteo",
    aliases: [{ code: "detail", label: { ru: "деталь" } }],
  },
  // the same code under another name in another crystal
  { code: "fact", label: { ru: "наблюдение", en: "observation" }, pack: "mine" },
];

test("a filter has one line for a name, with every code of it, sorted by the name", () => {
  const groups = kindGroups(vocab, "ru");
  expect(groups.map((g) => [g.label, g.codes])).toEqual([
    ["Изделие", ["artifact", "meteo_item"]],
    ["Факт", ["fact"]],
  ]);
  expect(groups.map((g) => g.also)).toEqual([["деталь"], ["наблюдение"]]);
  expect(groups[0]?.packs).toEqual(["core", "meteo"]);
  // an old link carries the code of an alias
  expect(kindGroupOf(groups, "detail")?.label).toBe("Изделие");
  // the names differ in English: two lines
  expect(kindGroups(vocab, "en").map((g) => g.label)).toEqual(["Fact", "Product", "Station part"]);
});

test("a choice has one line for a kind and names its origin only when two have one name", () => {
  expect(kindRows(vocab, "ru", i18n.t)).toEqual([
    { code: "artifact", label: "Изделие", origin: "основной набор" },
    { code: "meteo_item", label: "Изделие", origin: "meteo" },
    { code: "fact", label: "Факт", origin: undefined },
  ]);
});
