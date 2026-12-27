// The change from one text to another: applied to the first it gives the second, and it touches only what differs.
import { Text } from "@codemirror/state";
import { expect, it } from "vitest";
import { changesOf, lines } from "./textChange";

function apply(from: string, to: string): string {
  const start = Text.of(from.split("\n"));
  return changesOf(from, to).apply(start).toString();
}

it("gives the second text from the first", () => {
  const texts = [
    "",
    "\n",
    "одна строка",
    "одна строка\n",
    "одна\nдве\nтри",
    "две\nодна\n\nтри\n",
    "одна\nдве 😀 за́мок\nтри",
    "совсем другое",
  ];
  for (const from of texts) for (const to of texts) expect(apply(from, to), `${from} → ${to}`).toBe(to);
});

it("random texts come out exactly", () => {
  let seed = 812;
  const next = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const words = ["ветер", " ", "\n", "мачта", "😀", ".", "5 кПа"];
  const text = () => Array.from({ length: next(40) }, () => words[next(words.length)]).join("");
  for (let n = 0; n < 200; n++) {
    const [from, to] = [text(), text()];
    expect(apply(from, to)).toBe(to);
  }
});

it("changes the word alone: a cursor elsewhere stays at its place", () => {
  const from = "Нагрузка 5 кПа.\nВторая строка.";
  const change = changesOf(from, "Нагрузка 60 кПа.\nВторая строка.");
  const places: string[] = [];
  change.iterChanges((a, b, _c, _d, inserted) => places.push(`${from.slice(a, b)}→${inserted.toString()}`));
  expect(places).toEqual(["5→60"]);
  expect(change.mapPos(from.length, 1)).toBe(from.length + 1);
});

it("a line ends with \\n alone", () => {
  expect(lines("одна\r\nдве\rтри\n")).toBe("одна\nдве\nтри\n");
});
