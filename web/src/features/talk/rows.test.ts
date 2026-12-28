import type { components } from "../../api/schema";
import { calledIn } from "./names";
import {
  begunOf,
  daysOf,
  type Job,
  questionOf,
  restOf,
  rowsOf,
  spoken,
  spotOf,
  stepOf,
  type Turn,
  themesOf,
  tied,
} from "./rows";
import type { Sent } from "./sent";

const ref = (n: number) => `atm:0193b7c2-5e1a-7d40-9f2e-0000000000${String(n).padStart(2, "0")}`;
const source = (n: number, label: string) => ({ ref: ref(n), revision: 1, label, snippet: "" });
const day = (d: number, hour: number) => new Date(2026, 11, d, hour).toISOString();

const turn = (id: string, at: string, more: Partial<Turn> = {}): Turn => ({
  id,
  thread: "t",
  task: "ask",
  question: id,
  answer: "",
  created_at: at,
  sources: [],
  followups: [],
  ...more,
});
type Question = components["schemas"]["ChatQuestion"];
const open = (id: string, at: string, state: Question["state"]): Question => ({
  id,
  thread: "t",
  question: id,
  task: "ask",
  created_at: at,
  state,
  stage: null,
  reason: null,
});
const job = (id: string, at: string) =>
  ({
    message: id,
    created_at: at,
    job: { id, intent: "research", state: "running" },
  }) as unknown as Job;
const sent = (id: string, state: Sent["state"]): Sent => ({
  id,
  owner: "o",
  thread: "t",
  room: 1,
  text: id,
  at: day(25, 9),
  files: [],
  fresh: true,
  state,
});
const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

test("answers, open questions and jobs are one list by time; a question asked again stands at its end", () => {
  const turns = [turn("b", day(24, 11)), turn("d", day(24, 13))];
  const failed = [open("a", day(24, 10), "failed"), open("d", day(24, 13), "failed")];
  const jobs = [job("c", day(24, 12))];
  expect(ids(rowsOf(turns, failed, jobs, []))).toEqual(["a", "b", "c", "d"]);
  // on its way once more: not where it failed, and told once
  const again = rowsOf(turns, failed, jobs, [sent("a", "sending")]);
  expect(again.map((row) => `${row.kind} ${row.id}`)).toEqual(["turn b", "job c", "turn d", "sent a"]);
  // the service has begun with it: its own word is the better one
  const works = rowsOf(turns, [open("a", day(25, 9), "working")], jobs, [sent("a", "sending")]);
  expect(works.at(-1)).toMatchObject({ kind: "asked", id: "a" });
  // a work that began after it does not hide that he answers
  expect(ids(rowsOf([], [open("a", day(24, 10), "working")], jobs, []))).toEqual(["c", "a"]);
});

test("a day stands before the first question of a date", () => {
  const rows = rowsOf([turn("a", day(24, 9)), turn("b", day(24, 10)), turn("c", day(25, 9))], [], [], []);
  expect([...daysOf(rows)]).toEqual(["a", "c"]);
});

test("exchanges in a row with one theme are one part, a failed question belongs to the one before it", () => {
  const turns = [
    turn("a", day(24, 9)),
    turn("b", day(24, 10), { theme: "Мачта" }),
    turn("d", day(24, 12), { theme: "Мачта" }),
    turn("e", day(24, 13), { theme: "Лёд" }),
  ];
  const rows = rowsOf(turns, [open("c", day(24, 11), "failed")], [], []);
  expect(themesOf(rows).map((theme) => [theme.name, theme.rows])).toEqual([
    ["a", ["a"]],
    ["Мачта", ["b", "c", "d"]],
    ["Лёд", ["e"]],
  ]);
});

test("a number the model still wrote is the link of the word before it, but not in code", () => {
  const sources = [source(1, "Т-1"), source(2, "В-2")];
  const text = "Трос меняли в 2014 году [2]. `a [1]` и [9]";
  const words = tied(text, sources);
  expect(words).toBe(`Трос меняли в 2014 [[${ref(2)}|году]]. \`a [1]\` и [9]`);
  expect(spoken(words)).toBe("Трос меняли в 2014 году. `a [1]` и [9]");
});

test("only the records no word leads to are counted under an answer", () => {
  const sources = [source(1, "Т-1"), source(2, "В-2"), source(2, "В-2")];
  expect(restOf(`Стоит [[${ref(1)}|на мачте]].`, sources)).toEqual({ rest: [sources[2]], all: false });
  expect(restOf("Ничего не нашлось.", sources).all).toBe(true);
});

test("the work a card has begun is told once", () => {
  const offer = { how: "research", state: "left" } as unknown as Turn["offer"];
  const wish = turn("a", day(24, 9), { offer });
  const work = [job("b", day(24, 11))];
  expect([...begunOf(rowsOf([wish], [], work, []))]).toEqual(["a", "b"]);
  // another exchange between them: the work says itself what it is
  const apart = rowsOf([wish, turn("c", day(24, 10))], [], work, []);
  expect([...begunOf(apart)]).toEqual(["a"]);
  expect(apart.map(questionOf)).toEqual(["a", "c", "b"]);
});

test("the last question stands in the middle, a long one higher; many themes come closer", () => {
  expect(spotOf(600, 40)).toBe(300);
  expect(spotOf(600, 300)).toBe(212);
  expect(spotOf(600, 700)).toBe(20);
  expect(stepOf(600, 3)).toBe(16);
  expect(stepOf(600, 100)).toBe(7);
});

test("a crystal is called by its whole name, in any letters and quotes", () => {
  const crystals = [{ name: "Основной" }, { name: "СП 20: ветер" }, { name: "Лён" }];
  const called = (words: string) => calledIn(words, crystals).map(({ name }) => name);
  expect(called("Проверь «основной» и СП 20 — ветер.")).toEqual(["Основной", "СП 20: ветер"]);
  expect(called("Проверь всё о лёне и СП 20")).toEqual([]);
});
