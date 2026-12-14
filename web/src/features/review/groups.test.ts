import { arrange, facets, filterItems, groupKey, type Item, nextAfter } from "./groups";

const names = { none: "Без источника" };
const item = (n: number, doc: string | null, about: string[] = [], ref = `atm:${n}`): Item =>
  ({
    id: `i${n}`,
    ref,
    reason: "semantic",
    state: "queued",
    created_at: `2026-11-09T10:${String(n % 60).padStart(2, "0")}:00Z`,
    source: doc ? { object: `o-${doc}`, object_name: `${doc}.pdf` } : null,
    about: about.map((a) => ({ ref: a, label: a })),
  }) as Item;

// очередь в сотни пунктов: два документа, без источника и запись-объект без источника
const big = [
  ...Array.from({ length: 70 }, (_, n) => item(n, "СП", ["atm:a"])),
  ...Array.from({ length: 40 }, (_, n) => item(100 + n, "ГОСТ", ["atm:b"])),
  ...Array.from({ length: 10 }, (_, n) => item(200 + n, null)),
  item(300, null, [], "atm:x"),
];

test("по документам: больше пунктов — выше, «Без источника» последней", () => {
  const { rows, ordered } = arrange(big, "source", names);
  const heads = rows
    .filter((r) => r.kind === "head")
    .map((r) => (r.kind === "head" ? [r.name, r.count] : []));
  expect(heads).toEqual([
    ["СП.pdf", 70],
    ["ГОСТ.pdf", 40],
    ["Без источника", 11],
  ]);
  expect(ordered).toHaveLength(big.length);
  expect(groupKey(ordered[0] as Item)).toBe("o-СП");
});

test("по времени — как пришло, без заголовков", () => {
  const { rows } = arrange(big, "time", names);
  expect(rows.every((r) => r.kind === "item")).toBe(true);
});

test("следующий после решения — в той же группе, у последнего в группе — предыдущий в ней же", () => {
  const { ordered } = arrange(big, "source", names);
  const sp = ordered.filter((i) => groupKey(i) === "o-СП");
  expect(nextAfter(ordered, sp[0] as Item, "source")).toBe(sp[1]);
  expect(nextAfter(ordered, sp.at(-1) as Item, "source")).toBe(sp.at(-2));
  expect(nextAfter(ordered, ordered[0] as Item, "time")).toBe(ordered[1]);
});

test("фильтры документа и объекта; счётчики для выбора", () => {
  expect(filterItems(big, { object: "o-ГОСТ" })).toHaveLength(40);
  expect(filterItems(big, { about: "atm:a" })).toHaveLength(70);
  expect(filterItems(big, { about: "atm:x" })).toHaveLength(1);
  const f = facets(big, names);
  expect(f.docs.map((d) => [d.name, d.count])).toEqual([
    ["СП.pdf", 70],
    ["ГОСТ.pdf", 40],
    ["Без источника", 11],
  ]);
  expect(f.about[0]).toMatchObject({ key: "atm:a", count: 70 });
});

test("по причине: порядок причин, счётчик по всей очереди, следующий — в той же группе", () => {
  const its = [
    { ...item(1, null), reason: "warning" },
    { ...item(2, null), reason: "high_risk" },
    { ...item(3, null), reason: "warning" },
  ] as Item[];
  const { rows, ordered } = arrange(its, "reason", { none: "-", reason: (r) => `R:${r}` }, { warning: 120 });
  const heads = rows.flatMap((r) => (r.kind === "head" ? [[r.name, r.count, r.reason]] : []));
  expect(heads).toEqual([
    ["R:high_risk", 1, "high_risk"],
    ["R:warning", 120, "warning"],
  ]);
  expect(ordered.map((i) => i.id)).toEqual(["i2", "i1", "i3"]);
  expect(nextAfter(ordered, ordered[1] as Item, "reason")?.id).toBe("i3");
});
