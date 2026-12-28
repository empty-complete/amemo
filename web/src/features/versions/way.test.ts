// The line of the history (FINAL 6.2): it goes from every version to the text it was written from, and every piece of
// it is drawn once.
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import { forked, forty, graph, line, MY, node, SITE } from "../../test/versionGraph";
import { rowsOf } from "./rows";
import { lanesOf, wayOf } from "./way";

/** The way of these rows, all of one height, and the lines they stand on. */
function drawn(g: VersionGraph, ids: string[]) {
  const seen = ids.map((id) => g.nodes.find((n) => n.id === id) as VersionNode);
  const { lane, words } = lanesOf(g, MY, seen);
  const way = wayOf(
    g.nodes,
    lane,
    ids.map((id, i) => ({ id, y: i * 56 + 28 })),
  );
  return { way, words, lanes: ids.map((id) => lane.get(id)) };
}
/** Its straight pieces and its bends, by the numbers of the rows. */
const parts = (d: string) => d.split(/(?=M)/).filter(Boolean);
const mid = (row: number) => row * 56 + 28.5;

test("one line of versions is one straight piece, also of a server that names no text of before", () => {
  const nodes = [1, 2, 3].map((n) => node(`v${n}`, "mine", n, { parents: n > 1 ? [`v${n - 1}`] : [] }));
  const g = graph([line("mine", MY, "own", "v3")], nodes);
  const { way, words, lanes } = drawn(g, ["v3", "v2", "v1"]);
  expect(way.d).toBe(`M14.5 ${mid(0)}V${mid(2)}`);
  expect(way.points.map((p) => p.x)).toEqual([14.5, 14.5, 14.5]);
  expect([lanes, words]).toEqual([[0, 0, 0], 25]);
  for (const n of g.nodes) n.parents = [];
  expect(drawn(g, ["v3", "v2", "v1"]).way.d).toBe(way.d);
  // a version behind «Ещё 3» has no point, and the line goes on past its place
  expect(drawn(g, ["v3", "v1"]).way.d).toBe(`M14.5 ${mid(0)}V${mid(1)}`);
});

test("another crystal goes off from my text and comes back where it was joined", () => {
  const nodes = [
    node("m1", "mine", 1),
    node("s2", "site", 2, { parents: ["m1"] }),
    node("m3", "mine", 3, { parents: ["m1"] }),
    node("m4", "mine", 4, { parents: ["m3", "s2"], merge: true }),
  ];
  const g = graph([line("mine", MY, "own", "m4"), line("site", SITE, "cloud", "s2")], nodes);
  const { way, lanes, words } = drawn(g, ["m4", "m3", "s2", "m1"]);
  expect([lanes, words]).toEqual([[0, 0, 1, 0], 35]);
  expect(parts(way.d)).toEqual([
    `M14.5 ${mid(0)}V${mid(3)}`,
    // the side of the other crystal: from the joined text down to its own one, then on to where it went off
    `M24.5 ${mid(0) + 10}V${mid(3) - 10}`,
    `M14.5 ${mid(0)}H14.5A10 10 0 0 1 24.5 ${mid(0) + 10}`,
    `M24.5 ${mid(3) - 10}A10 10 0 0 1 14.5 ${mid(3)}H14.5`,
  ]);
});

test("what was offered stands on the last line: waiting, declined, and accepted where it came back", () => {
  const g = forked();
  const all = ["s3", "p1", "p2", "s2", "m2", "m1"];
  expect(drawn(g, all).lanes).toEqual([1, 2, 2, 1, 0, 0]);
  // no row of the site in sight: its line takes no room
  expect(drawn(g, ["p1", "m2", "m1"]).lanes).toEqual([1, 0, 0]);
  const taken = graph(
    [line("site", SITE, "cloud", "s4")],
    [
      node("s1", "site", 1),
      node("p2", "site", 2, { parents: ["s1"] }),
      node("p3", "site", 3, { parents: ["p2"] }),
      node("s4", "site", 4, { parents: ["s1", "p3"], merge: true, event: { kind: "accepted" } }),
    ],
  );
  const { way, lanes } = drawn(taken, ["s4", "p3", "p2", "s1"]);
  expect(lanes).toEqual([0, 1, 1, 0]);
  expect(parts(way.d).slice(0, 2)).toEqual([
    `M14.5 ${mid(0)}V${mid(3)}`,
    `M24.5 ${mid(0) + 10}V${mid(3) - 10}`,
  ]);
});

test("40 versions of three crystals: folded or open, no line breaks and none is drawn twice", () => {
  const g = forty();
  const shown = (open: string[]) => rowsOf(g, new Set(open)).flatMap((r) => ("node" in r ? [r.node.id] : []));
  for (const ids of [shown([]), shown(g.nodes.map((n) => n.id))]) {
    const { way, words } = drawn(g, ids);
    expect(words).toBe(45);
    const all = parts(way.d);
    expect(new Set(all).size).toBe(all.length);
    // mine from the newest to the first one without a gap
    expect(all[0]).toBe(`M14.5 ${mid(0)}V${mid(ids.length - 1)}`);
    // the site and the store: each one piece of its own
    const straight = all.filter((x) => /^M[\d.]+ [\d.]+V/.test(x));
    expect(straight.map((x) => x.slice(1, 5)).sort()).toEqual(["14.5", "24.5", "34.5"]);
  }
  expect(shown([])).toHaveLength(8);
});
