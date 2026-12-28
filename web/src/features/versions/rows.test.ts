// What the list of versions shows and what a version is compared with (FINAL 6.3, 6.5): pure, the service gives the
// nodes and their parents.
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import { forked, graph, line, MY, node, SITE } from "../../test/versionGraph";
import { rowsOf, technical } from "./rows";
import { baseOf, visible } from "./tree";

const byId = (g: VersionGraph, id: string) => g.nodes.find((n) => n.id === id) as VersionNode;
const base = (g: VersionGraph, id: string) => baseOf(g, g.nodes, byId(g, id))?.id;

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

test("every other version is compared with the one it was written from, on its own line", () => {
  const g = forked();
  expect(base(g, "s3")).toBe("s2");
  // the first text of the other crystal was written from mine
  expect(base(g, "s2")).toBe("m1");
  expect(base(g, "m2")).toBe("m1");
  expect(base(g, "m1")).toBeUndefined();
  // a joined one with the side that joined; an older server names no text of before
  g.nodes.push(node("m4", "mine", 10, { parents: ["m3", "s3"], merge: true }));
  expect(base(g, "m4")).toBe("m2");
  byId(g, "s3").parents = [];
  expect(base(g, "s3")).toBe("s2");
});

const ids = (g: VersionGraph, shown: string[] = []) =>
  rowsOf(g, new Set(shown)).map((r) => ("node" in r ? r.node.id : r.fold.map((n) => n.id)));

test("a long run of ordinary versions is one row; the first, the present and a joined one never hide", () => {
  const nodes = Array.from({ length: 9 }, (_, i) =>
    node(`v${i + 1}`, "mine", i + 1, i ? { parents: [`v${i}`] } : { event: { kind: "created" } }),
  );
  const g = graph([line("mine", MY, "own", "v9")], nodes);
  expect(ids(g)).toEqual(["v9", "v8", ["v7", "v6", "v5", "v4", "v3", "v2"], "v1"]);
  // one that came by its address stands among them; a row that is seen already moves nothing when it is chosen
  const with5 = ["v9", "v8", ["v7", "v6"], "v5", ["v4", "v3", "v2"], "v1"];
  expect(ids(g, ["v5"])).toEqual(with5);
  expect(ids(g, ["v5", "v8", "v1"])).toEqual(with5);
  byId(g, "v5").merge = true;
  expect(ids(g)).toEqual(["v9", "v8", "v7", "v6", "v5", "v4", "v3", "v2", "v1"]);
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
