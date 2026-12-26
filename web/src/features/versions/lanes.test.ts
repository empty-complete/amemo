import type { VersionLine, VersionNode } from "../../api/queries/versions";
import { foldRows } from "./fold";
import { layout, type Row } from "./lanes";

const line = (id: string, kind: VersionLine["kind"] = "cloud"): VersionLine =>
  ({ id, kind, ref: `atm:${id}`, head: "", can: [] }) as unknown as VersionLine;
const node = (id: string, lineId: string, parents: string[], over: Partial<VersionNode> = {}): Row => ({
  kind: "node",
  node: {
    id,
    line: lineId,
    n: 1,
    parents,
    at: "2026-12-23T08:00:00Z",
    who: { name: null, others: false },
    current: false,
    shared: false,
    merge: parents.length > 1,
    sent: false,
    only_yours: false,
    kept: false,
    has_text: true,
    can: [],
    ...over,
  } as VersionNode,
});

test("one line: every dot in column 0, joined top to bottom, the last one closed", () => {
  const L = layout(
    [line("mine", "own")],
    [node("c", "mine", ["b"]), node("b", "mine", ["a"]), node("a", "mine", [])],
    5,
  );
  expect(L.width).toBe(1);
  expect(L.graph.map((g) => g.dot?.col)).toEqual([0, 0, 0]);
  expect(L.graph[0]?.segs).toEqual([{ col: 0, part: "bottom", dotted: false }]);
  expect(L.graph[1]?.segs.map((s) => s.part).sort()).toEqual(["bottom", "top"]);
  expect(L.graph[2]?.segs).toEqual([{ col: 0, part: "top" }]);
  expect(L.graph.some((g) => g.open)).toBe(false);
});

test("mine is always the first column and the accent; others take the lane tones in turn", () => {
  const L = layout([line("a"), line("mine", "own"), line("b")], [], 5);
  expect(L.lanes).toEqual([
    { line: "mine", col: 0, tone: 0 },
    { line: "a", col: 1, tone: 1 },
    { line: "b", col: 2, tone: 2 },
  ]);
});

test("a fork runs in the child's column and bends into the shared dot", () => {
  const L = layout(
    [line("mine", "own"), line("lab")],
    [node("m2", "mine", ["s"]), node("l2", "lab", ["s"]), node("s", "mine", [], { shared: true })],
    5,
  );
  // the lab dot goes down in its own column 1 to the row of the shared dot, then bends into column 0
  expect(L.graph[1]?.segs).toContainEqual({ col: 1, part: "bottom", dotted: false });
  expect(L.graph[2]?.bends).toContainEqual({ from: 1, to: 0, at: "top" });
  // the own line passes the lab row in column 0
  expect(L.graph[1]?.segs).toContainEqual({ col: 0, part: "full", dotted: false });
});

test("a merge is a diamond whose second parent runs in the parent's column", () => {
  const L = layout(
    [line("mine", "own"), line("lab")],
    [
      node("m", "mine", ["m1", "l1"]),
      node("l1", "lab", ["s"]),
      node("m1", "mine", ["s"]),
      node("s", "mine", []),
    ],
    5,
  );
  expect(L.graph[0]?.dot).toEqual({ col: 0, shape: "diamond" });
  expect(L.graph[0]?.bends).toContainEqual({ from: 1, to: 0, at: "bottom" });
  expect(L.graph[1]?.segs).toContainEqual({ col: 1, part: "top" });
});

test("three branches keep three columns; beyond the limit a line is hidden with its dots", () => {
  const lines = [line("mine", "own"), line("a"), line("b"), line("c")];
  const rows = [
    node("c1", "c", ["s"]),
    node("b1", "b", ["s"]),
    node("a1", "a", ["s"]),
    node("s", "mine", []),
  ];
  const all = layout(lines, rows, 5);
  expect(all.width).toBe(4);
  expect(all.graph.map((g) => g.dot?.col)).toEqual([3, 2, 1, 0]);
  const cut = layout(lines, rows, 3);
  expect(cut.hidden).toEqual(["c"]);
  expect(cut.rows).toHaveLength(3);
});

test("two servers are two lines of their own", () => {
  const L = layout(
    [line("mine", "own"), line("lab"), line("field")],
    [node("f1", "field", ["s"]), node("l1", "lab", ["s"]), node("s", "mine", [])],
    5,
  );
  expect(L.lanes.map((l) => l.tone)).toEqual([0, 1, 2]);
  expect(L.graph[0]?.dot?.col).toBe(2);
});

test("a folded run draws its line dotted", () => {
  const L = layout(
    [line("mine", "own")],
    [{ ...node("b", "mine", ["a"]), folded: 4 } as Row, node("a", "mine", [])],
    5,
  );
  expect(L.graph[0]?.segs).toEqual([{ col: 0, part: "bottom", dotted: true }]);
});

test("a parent not in the list leaves an open dotted stub", () => {
  const L = layout([line("mine", "own")], [node("b", "mine", ["gone"])], 5);
  expect(L.graph[0]?.open).toBe(true);
  expect(L.graph[0]?.segs).toEqual([{ col: 0, part: "bottom", dotted: true }]);
});

test("events stand between dots without a dot and carry the lines through", () => {
  const rows: Row[] = [
    node("b", "mine", ["a"]),
    { kind: "event", id: "e", at: "2026-12-22T00:00:00Z", text: "статус" },
    node("a", "mine", []),
  ];
  const L = layout([line("mine", "own")], rows, 5);
  expect(L.graph[1]?.dot).toBeNull();
  expect(L.graph[1]?.segs).toEqual([{ col: 0, part: "full", dotted: false }]);
});

test("500 dots lay out at once", () => {
  const rows: Row[] = Array.from({ length: 500 }, (_, i) =>
    node(`n${500 - i}`, "mine", 500 - i > 1 ? [`n${499 - i}`] : []),
  );
  const t0 = performance.now();
  const L = layout([line("mine", "own")], rows, 5);
  expect(L.graph).toHaveLength(500);
  expect(performance.now() - t0).toBeLessThan(500);
});

// --- the fold, made in the browser ---

const plain = (id: string, parent: string | null, extra: Partial<VersionNode> = {}) =>
  (node(id, "mine", parent ? [parent] : [], extra) as { node: VersionNode }).node;

test("a run of more than three ordinary dots shows its newest and «ещё N», which opens it", () => {
  const nodes = [
    plain("r6", "r5", { current: true }),
    plain("r5", "r4"),
    plain("r4", "r3"),
    plain("r3", "r2"),
    plain("r2", "r1"),
    plain("r1", null),
  ];
  const rows = foldRows(nodes, new Set(), new Set());
  expect(rows.map((r) => (r.kind === "node" ? r.node.id : r.kind))).toEqual(["r6", "r5", "fold"]);
  // the shown dot points past the hidden ones, so its line stays whole
  const head = rows[1] as { node: VersionNode };
  expect(head.node.parents).toEqual(["r1"]);
  expect(rows.find((r) => r.kind === "fold")).toMatchObject({ count: 4 });
  const open = foldRows(nodes, new Set(), new Set(["r5"]));
  expect(open.filter((r) => r.kind === "node")).toHaveLength(6);
});

test("a dot the address names is never folded", () => {
  const nodes = [
    plain("r6", "r5", { current: true }),
    plain("r5", "r4"),
    plain("r4", "r3"),
    plain("r3", "r2"),
    plain("r2", "r1"),
    plain("r1", null),
  ];
  const rows = foldRows(nodes, new Set(["r2"]), new Set());
  expect(rows.some((r) => r.kind === "node" && r.node.id === "r2")).toBe(true);
  expect(rows.some((r) => r.kind === "fold")).toBe(false);
});
