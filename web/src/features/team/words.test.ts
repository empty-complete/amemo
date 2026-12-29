// The days of a member and of an invitation, in both languages; what a person compares is a number on screen.
import { expect, test } from "vitest";
import mainEn from "../../i18n/en.json";
import mainRu from "../../i18n/ru.json";
import en from "./i18n/en.json";
import ru from "./i18n/ru.json";
import { dayWords, endWords } from "./words";

test("a member's day has the year only when it is another one, the end of an invitation has none", () => {
  const december = `${new Date().getFullYear()}-12-01T12:00:00`;
  expect([dayWords(december, "ru"), dayWords(december, "en")]).toEqual(["1 декабря", "1 December"]);
  expect(dayWords("2020-12-01T12:00:00", "en")).toBe("1 December 2020");
  const end = "2099-01-04T12:00:00";
  expect([endWords(end, "ru"), endWords(end, "en")]).toEqual(["4 января", "4 January"]);
});

/** Every sentence of a dictionary, without the names of its values. */
const said = (words: unknown): string[] =>
  typeof words === "string"
    ? [words.replace(/\{\{\w+\}\}/g, "")]
    : Object.values(words as Record<string, unknown>).flatMap(said);

test("the group «Новый номер», the journal and the refusals call it a number, never an id", () => {
  const codes = [mainRu.error.code, mainEn.error.code];
  const refusals = codes.map((c) => [c.barred, c.identity_taken, c.identity_remote]);
  const words = said([ru, en, mainRu.team, mainEn.team, refusals]);
  expect(words.filter((text) => /\bid\b/i.test(text))).toEqual([]);
});
