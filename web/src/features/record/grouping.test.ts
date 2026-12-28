import { type Found, groups, type LinkView, mentionRows, sorted, standing, type Words } from "./grouping";

const rels = (many?: boolean): Record<string, string> => ({
  "part_of:in": "Состоит из",
  "part_of:out": "Входит в",
  "about:out": "О чём",
  "used_in:out": "Применяется в",
  "answers:in": many ? "Ответы" : "Ответ",
  "contradicts:in": "Противоречит",
  "contradicts:out": "Противоречит",
  "see_also:in": "Связано с",
  "see_also:out": "Связано с",
  "related:in": "Связано с",
  "related:out": "Связано с",
});
const words: Words = {
  documents: "Документы",
  other: "Другие связи",
  kind: (code) => `виды ${code}`,
  rel: (rel, incoming, many) => rels(many)[`${rel}:${incoming ? "in" : "out"}`],
};

const SELF = "atm:self";
let n = 0;
const link = (rel: string, direction: "in" | "out", ref: string, other: object = {}): LinkView => ({
  id: `l-${n++}`,
  rel,
  direction,
  other: { ref: `atm:${ref}`, label: ref, kind: "artifact", ...other },
  created_at: "2026-12-10T10:00:00Z",
});
const many = (length: number, make: (i: number) => LinkView) => Array.from({ length }, (_, i) => make(i));
const found = (over: Partial<Found> = {}): Found => ({
  self: SELF,
  values: [],
  links: [],
  about: [],
  kinds: [],
  tags: [],
  ...over,
});

test("38 связей и 60 упоминаний: каждая запись один раз, счёт строки — число её записей", () => {
  const links = [
    ...many(20, (i) => link("part_of", "in", `doc-${i}`, { kind: "document" })),
    ...many(12, (i) => link("part_of", "in", `part-${i}`)),
    ...many(6, (i) => link("used_in", "out", `use-${i}`)),
    // the same record by a second relation, and the thing in the grey line
    link("see_also", "out", "part-3"),
    link("part_of", "out", "place"),
  ];
  const kinds = [
    { kind: "fact", count: 25, tags: [] },
    { kind: "parameter", count: 20, tags: [] },
    { kind: "decision", count: 10, tags: [] },
    { kind: "note", count: 5, tags: [] },
  ];
  const got = groups(found({ links, kinds, place: "atm:place", values: ["atm:v1", "atm:v2"] }), words);
  expect(got.few).toBe(false);
  // seven groups: the first five and one line of words
  expect(got.lines.map((l) => [l.word, l.count])).toEqual([
    ["виды fact", 25],
    ["Документы", 20],
    ["виды parameter", 18],
    ["Состоит из", 12],
    ["виды decision", 10],
  ]);
  expect(got.rest.map((l) => [l.word, l.count])).toEqual([
    ["Применяется в", 6],
    ["виды note", 5],
  ]);
  expect(got.total).toBe(96);
  const refs = [...got.lines, ...got.rest].flatMap((l) => l.rows.map((r) => r.ref));
  expect(new Set(refs).size).toBe(38);
  expect(refs).not.toContain("atm:place");
});

test("пять — строками, шесть — закрытыми линиями", () => {
  const five = many(5, (i) => link("see_also", "out", `a-${i}`));
  expect(groups(found({ links: five }), words).few).toBe(true);
  expect(groups(found({ links: [...five, link("related", "in", "b")] }), words)).toMatchObject({
    few: false,
    lines: [{ word: "Связано с", count: 6 }],
  });
});

test("слово отношения: своё без обратного — «Другие связи», спор одной линией, ответов много", () => {
  const got = groups(
    found({
      links: [
        link("feeds", "in", "a"),
        link("contradicts", "in", "b"),
        link("contradicts", "out", "c"),
        link("answers", "in", "d"),
        link("answers", "in", "e"),
      ],
    }),
    words,
  );
  expect(got.lines.map((l) => [l.word, l.count])).toEqual([
    ["Противоречит", 2],
    ["Ответы", 2],
    ["Другие связи", 1],
  ]);
});

test("убранные и объединённые не стоят в строках; документ об этой записи — среди документов", () => {
  const got = groups(
    found({
      links: [
        link("see_also", "out", "gone", { status: "deprecated" }),
        link("see_also", "out", "joined", { merged: true }),
        link("merged_into", "in", "was"),
        link("part_of", "in", "file", { kind: "document" }),
      ],
      about: [{ ref: "atm:thing", label: "Дорога", kind: "artifact" }],
      kinds: [{ kind: "document", count: 2, tags: ["акты"] }],
    }),
    words,
  );
  expect(got.lines.map((l) => [l.word, l.count, l.asks])).toEqual([
    ["Документы", 3, ["document"]],
    ["О чём", 1, []],
  ]);
  expect(got.lines[0]?.tags).toEqual(["акты"]);
});

test("слова после счёта: теги двух записей и больше, без тегов самой записи", () => {
  const links = [
    link("part_of", "in", "a", { tags: ["опоры", "канат", "дорога"] }),
    link("part_of", "in", "b", { tags: ["опоры", "дорога"] }),
    link("part_of", "in", "c", { tags: ["опоры", "привод"] }),
  ];
  expect(groups(found({ links, tags: ["дорога"] }), words).lines[0]?.tags).toEqual(["опоры"]);
});

test("страница упоминаний не повторяет того, что уже стоит", () => {
  const stands = standing(found({ links: [link("see_also", "out", "a")], values: ["atm:v"] }));
  const row = (ref: string) => ({
    ref: `atm:${ref}`,
    target: "atom" as const,
    label: ref,
    kind_or_class: "fact",
    status: "draft" as const,
    recorded_at: "2026-12-10T10:00:00Z",
    agent: "person:anna",
  });
  expect(mentionRows([row("a"), row("v"), row("new")], stands).map((r) => r.label)).toEqual(["new"]);
});

test("части — по имени, числа как числа; прочее — новое сверху, один день по имени", () => {
  const row = (label: string, at: string) => ({ ref: `atm:${label}`, label, kind: "", tags: [], at });
  const rows = [
    row("Опора 10", "2026-12-12T10:00:00Z"),
    row("Опора 2", "2026-12-12T09:00:00Z"),
    row("Канат", "2026-12-20T10:00:00Z"),
  ];
  expect(sorted(rows, true, "ru").map((r) => r.label)).toEqual(["Канат", "Опора 2", "Опора 10"]);
  expect(sorted(rows, false, "ru").map((r) => r.label)).toEqual(["Канат", "Опора 2", "Опора 10"]);
  const two = [row("А", "2026-12-01T10:00:00Z"), row("Я", "2026-12-02T10:00:00Z")];
  expect(sorted(two, false, "ru")[0]?.label).toBe("Я");
});
