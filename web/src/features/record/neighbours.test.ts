// «Окрестность» (FINAL 5.3): which records stand around one, and where, so that no name lies on another one.
import type { Line, Row } from "./grouping";
import { above, MIDDLE, neighboursOf, pairsOf, type Spot, spotsOf } from "./neighbours";

const row = (name: string): Row => ({
  ref: `atm:${name}`,
  label: name,
  kind: "note",
  tags: [],
  at: "2026-12-01",
});
const line = (word: string, names: string[], asks: string[] = []): Line => ({
  key: word,
  word,
  count: names.length,
  tags: [],
  rows: names.map(row),
  asks,
  parts: false,
  kinds: [],
});
const names = (...args: Parameters<typeof neighboursOf>) => neighboursOf(...args).map((x) => x.label);

test("the thing comes first, then one record of every line in turn, eight at most, each once", () => {
  const thing = { ref: "ent:bridge", label: "bridge" };
  const lines = [
    line("parts", ["a1", "a2", "a3", "a4", "a5"]),
    line("documents", ["b1"]),
    line("related", ["bridge", "c1", "c2"]),
  ];
  const all = ["bridge", "a1", "b1", "a2", "c1", "a3", "c2", "a4"];
  expect(names(thing as never, lines, [], new Set(), "ru")).toEqual(all);
  expect(names(undefined, [line("related", ["x"])], [], new Set(), "ru")).toEqual(["x"]);
  // a record that only names this one stands with its kind, unless a link has brought it already
  const more = { kind_or_class: "note", recorded_at: "2026-12-02" };
  const said = (name: string) => ({ ...row(name), ...more }) as never;
  const notes = line("notes", [], ["note"]);
  expect(names(undefined, [notes], [said("n1"), said("n2")], new Set(["n1"]), "ru")).toEqual(["n2"]);
});

/** A name of two lines with its point, in pixels: as wide and as high as page.css has it. */
function box({ x, y }: Spot, width: number, height: number) {
  const half = Math.min(116, width * 0.34) / 2;
  const [cx, cy] = [(x * width) / 100, (y * height) / 100];
  const [top, bottom] = above({ x, y }) ? [cy - 41, cy + 7] : [cy - 7, cy + 41];
  return { left: cx - half, right: cx + half, top, bottom };
}
type Box = ReturnType<typeof box>;
const touch = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// the panel of 320 and of 400, at its lowest and at its highest
test.each([
  [296, 432],
  [296, 576],
  [376, 432],
  [376, 576],
])("in %i × %i no name lies on another one, on the middle or over the edge", (width, height) => {
  const [cx, cy] = [(MIDDLE.x * width) / 100, (MIDDLE.y * height) / 100];
  const middle = { left: cx - 7, right: cx + 7, top: cy - 7, bottom: cy + 7 };
  for (let count = 1; count <= 8; count++) {
    const all = [middle, ...spotsOf(count).map((at) => box(at, width, height))];
    expect(all).toHaveLength(count + 1);
    for (const [i, a] of all.entries()) {
      const inside = a.left >= 0 && a.right <= width && a.top >= 0 && a.bottom <= height;
      const meets = all.slice(i + 1).some((b) => touch(a, b));
      expect([inside, meets], `${i} of ${count}`).toEqual([true, false]);
    }
  }
});

test("neighbours linked with each other: each pair once, by either of the two addresses", () => {
  const edge = (src: string, dst: string) => ({ src: `atm:${src}`, dst: `atm:${dst}` });
  const edges = [edge("a", "b"), edge("b", "a"), edge("me", "a"), edge("c", "b"), edge("a", "a")];
  expect(pairsOf(["atm:a", "ent:b", "atm:c"], edges)).toEqual([
    [0, 1],
    [1, 2],
  ]);
});
