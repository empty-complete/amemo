// Graphs of versions for the tests of the history: what the service would answer, written by hand.
import type { VersionGraph, VersionLine, VersionNode } from "../api/queries/versions";

export const MY = "atm:mine";
export const SITE = "atm:site";

export const node = (
  id: string,
  line: string,
  day: number,
  over: Partial<VersionNode> = {},
): VersionNode => ({
  id,
  line,
  n: day,
  parents: [],
  at: new Date(Date.UTC(2026, 10, day, 10)).toISOString(),
  who: { name: "Анна", others: false, agent: null, observed_model: null, effort: null },
  current: false,
  shared: false,
  merge: false,
  sent: false,
  only_yours: false,
  kept: false,
  has_text: true,
  can: [],
  ...over,
});

export const line = (
  id: string,
  ref: string,
  kind: VersionLine["kind"],
  head: string,
  crystal = kind === "own" ? "Основной" : "Стройка",
): VersionLine => ({
  id,
  ref,
  kind,
  crystal: { id: `c-${crystal}`, name: crystal },
  who: null,
  other_device: false,
  head,
  state: null,
  base: null,
  synced_at: null,
  connection: null,
  answer: null,
  can: [],
  retired: false,
});

export const graph = (versions: VersionLine[], nodes: VersionNode[]): VersionGraph => ({
  shown: null,
  versions,
  nodes: nodes.sort((a, b) => b.at.localeCompare(a.at)),
  next: null,
  shortened: false,
  server: "ok",
  wanted: null,
});

/** Mine: m1, m2 and a revision of the program over it. The site: m1, s2, s3. Two proposals over s2, one declined. */
export const forked = () =>
  graph(
    [
      line("mine", MY, "own", "m3"),
      line("site", SITE, "cloud", "s3"),
      line("asks", SITE, "branch", "p1"),
      line("no", SITE, "branch", "p2"),
    ],
    [
      node("m1", "mine", 1, { shared: true, event: { kind: "created" } }),
      node("m2", "mine", 2, { parents: ["m1"] }),
      node("m3", "mine", 9, { parents: ["m2"], technical: true, current: true }),
      node("s2", "site", 3, { parents: ["m1"] }),
      node("s3", "site", 6, { parents: ["s2"], current: true }),
      node("p1", "asks", 5, { parents: ["s2"], proposal: "i1" }),
      node("p2", "no", 4, { parents: ["s2"], event: { kind: "declined" } }),
    ],
  );

/** A year of one record: 40 versions of three crystals. Mine are v1–v12 and v19–v33; the site goes off at v6 with
 * v13–v18, which v19 joins; the store goes off at v20 with v34–v38; v39 and v40 are mine again. */
export function forty(): VersionGraph {
  /** What was not written from the one before it. */
  const from: Record<number, string[]> = { 1: [], 13: ["v6"], 19: ["v12", "v18"], 34: ["v20"], 39: ["v33"] };
  const nodes = Array.from({ length: 40 }, (_, i) => {
    const n = i + 1;
    const where = n > 12 && n < 19 ? "site" : n > 33 && n < 39 ? "store" : "mine";
    return node(`v${n}`, where, n, {
      parents: from[n] ?? [`v${i}`],
      ...(n === 1 ? { event: { kind: "created" as const } } : {}),
      merge: n === 19,
      current: [18, 38, 40].includes(n),
    });
  });
  const versions = [
    line("mine", MY, "own", "v40"),
    line("site", SITE, "cloud", "v18"),
    line("store", "atm:store", "cloud", "v38", "Склад"),
  ];
  return graph(versions, nodes);
}
