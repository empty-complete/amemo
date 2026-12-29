// The days of a member and of an invitation, in both languages.
import { expect, test } from "vitest";
import { dayWords, endWords } from "./words";

test("a member's day has the year only when it is another one, the end of an invitation has none", () => {
  const december = `${new Date().getFullYear()}-12-01T12:00:00`;
  expect([dayWords(december, "ru"), dayWords(december, "en")]).toEqual(["1 декабря", "1 December"]);
  expect(dayWords("2020-12-01T12:00:00", "en")).toBe("1 December 2020");
  const end = "2099-01-04T12:00:00";
  expect([endWords(end, "ru"), endWords(end, "en")]).toEqual(["4 января", "4 January"]);
});
