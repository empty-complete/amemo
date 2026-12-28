import { marksOf } from "./lit";
import { signOf, withoutSign } from "./signs";

/** What is half bold in a name. */
const lit = (name: string, typed: string) => marksOf(name, typed).map(([from, to]) => name.slice(from, to));

test("the letters are marked where a word begins: the whole text, else its words, also in another form", () => {
  expect(lit("Нагрузка на анкер", "нагр")).toEqual(["Нагр"]);
  expect(lit("Перегрузка анкера", "груз")).toEqual([]);
  expect(lit("Анкер: нагрузка", "нагрузка анкер")).toEqual(["Анкер", "нагрузка"]);
  expect(lit("Нагрузки и воздействия", "нагрузка")).toEqual(["Нагрузки"]);
  expect(lit("СП 20.13330.2016", "20.13330")).toEqual(["20.13330"]);
});

test("a sign counts only where a word begins and before the caret; after Esc it is a letter", () => {
  expect(signOf("ветер @бор", 10, null)).toEqual({ at: 6, end: 10, sign: "@", word: "бор" });
  expect(signOf("ветер @бор", 5, null)).toBeNull();
  expect(signOf("5 м/с", 5, null)).toBeNull();
  expect(signOf("/", 1, 0)).toBeNull();
  const sign = signOf("ветер #кре зимой", 10, null);
  expect(sign && withoutSign("ветер #кре зимой", sign)).toBe("ветер зимой");
});
