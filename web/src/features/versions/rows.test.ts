// What the list of versions shows and what a version is compared with (FINAL 6.3, 6.5): pure, the service gives the
// nodes and their parents.
import type { VersionGraph, VersionLine, VersionNode } from "../../api/queries/versions";
import { rowsOf, technical } from "./rows";
import { baseOf, visible } from "./tree";

const MY = "atm:mine";
const SITE = "atm:site";
const at = (n: number) => `2026-12-${String(n).padStart(2, "0")}T10:00:00Z`;
const who = (name: string) => ({ name, others: false, agent: null, observed_model: null, effort: null });
const node = (id: string, line: string, day: number, over: Partial<VersionNode> = {}): VersionNode => ({
  id,
  line,
  n: day,
  parents: [],
  at: at(day),
  who: who("Анна"),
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
const line = (id: string, ref: string, kind: VersionLine["kind"], head: string): VersionLine => ({
  id,
  ref,
  kind,
  crystal: kind === "own" ? { id: "c0", name: "Основной" } : { id: "c1", name: "Стройка" },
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
const graph = (versions: VersionLine[], nodes: VersionNode[]): VersionGraph => ({
  shown: null,
  versions,
  nodes: nodes.sort((a, b) => b.at.localeCompare(a.at)),
  next: null,
  shortened: false,
  server: "ok",
  wanted: null,
});

/** Mine: m1, m2 and a revision of the program over it. The site: m1, s2, s3. Two proposals over s2, one declined. */
const forked = () =>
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
const byId = (g: VersionGraph, id: string) => g.nodes.find((n) => n.id === id) as VersionNode;
const base = (g: VersionGraph, id: string, ref = MY) => baseOf(g, g.nodes, byId(g, id), ref)?.id;

test("a revision of the program is no version: the text of the reader stands under it", () => {
  const g = forked();
  expect(visible(g.nodes, "m3")?.id).toBe("m2");
  expect(technical(g).map((n) => n.id)).toEqual(["m3"]);
  // without the version before it in the answer it is all there is to show
  expect(visible([byId(g, "m3")], "m3")?.id).toBe("m3");
});

test("a proposal, also a declined one, is compared with the text it was written to, not with what came since", () => {
  const g = forked();
  expect(base(g, "p1")).toBe("s2");
  expect(base(g, "p2")).toBe("s2");
});

test("a version of another crystal is compared with my present text, my own one with the one before it", () => {
  const g = forked();
  expect(base(g, "s3")).toBe("m2");
  expect(base(g, "m2")).toBe("m1");
  expect(base(g, "m1")).toBeUndefined();
  // the page of the record of the crystal: there its own line is the present one
  expect(base(g, "s3", SITE)).toBe("s2");
});

const ids = (g: VersionGraph, shown: string[] = []) =>
  rowsOf(g, new Set(shown)).map((r) => ("node" in r ? r.node.id : r.fold.map((n) => n.id)));

test("a long run of ordinary versions is one row; the first, the present and a joined one never hide", () => {
  const nodes = Array.from({ length: 9 }, (_, i) =>
    node(`v${i + 1}`, "mine", i + 1, i ? { parents: [`v${i}`] } : { event: { kind: "created" } }),
  );
  const g = graph([line("mine", MY, "own", "v9")], nodes);
  expect(ids(g)).toEqual(["v9", "v8", ["v7", "v6", "v5", "v4", "v3", "v2"], "v1"]);
  const all = ["v9", "v8", "v7", "v6", "v5", "v4", "v3", "v2", "v1"];
  expect(ids(g, ["v5"])).toEqual(all);
  byId(g, "v5").merge = true;
  expect(ids(g)).toEqual(all);
});

test("three ordinary versions in a row are not folded, and only five waiting proposals stand", () => {
  const nodes = [1, 2, 3, 4].map((n) => node(`v${n}`, "mine", n, { parents: n > 1 ? [`v${n - 1}`] : [] }));
  expect(ids(graph([line("mine", MY, "own", "v4")], nodes))).toEqual(["v4", "v3", "v2", "v1"]);
  const asks = Array.from({ length: 7 }, (_, i) =>
    node(`p${i + 1}`, "asks", i + 2, { proposal: `i${i}`, parents: ["s1"] }),
  );
  const g = graph(
    [line("site", SITE, "cloud", "s1"), line("asks", SITE, "branch", "p7")],
    [node("s1", "site", 1), ...asks],
  );
  expect(ids(g)).toEqual(["p7", "p6", "p5", "p4", "p3", ["p2", "p1"], "s1"]);
});
