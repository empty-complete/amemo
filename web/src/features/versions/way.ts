// The thin line at the rows of the history (FINAL 6.2): which text came from which. Pure: the graph gives the versions
// and what each was written from, the list gives the height of the middle of every row, and here is the way between.
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import { offered, ownLine, parentsOf } from "./tree";

/** The first line stands so far from the edge of the row, the next ones a step further. */
const FIRST = 14;
const STEP = 10;
/** Between the last line and the words. */
const GAP = 11;
/** Every bend is a quarter of this circle. */
const BEND = 10;

export type WayRow = { id: string; y: number };
export type Way = { d: string; points: { id: string; x: number; y: number }[]; width: number };

/** Texts offered to a crystal and taken into it: they went off and came back where they were accepted. */
function accepted(graph: VersionGraph): Set<string> {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  /** From a version down its own line, by the text each was written from. */
  const chain = (id: string | undefined, line: string, stop?: Set<string>) => {
    const all = new Set<string>();
    for (let at = nodes.get(id ?? ""); at?.line === line && !all.has(at.id) && !stop?.has(at.id); ) {
      all.add(at.id);
      at = nodes.get(parentsOf(graph.nodes, at)[0] ?? "");
    }
    return all;
  };
  const out = new Set<string>();
  for (const line of graph.versions) {
    const main = chain(line.head, line.id);
    for (const node of graph.nodes)
      if (main.has(node.id))
        for (const side of parentsOf(graph.nodes, node).slice(1))
          for (const one of chain(side, line.id, main)) out.add(one);
  }
  return out;
}

/** Which line every version stands on, from the left: my own text (or that of the crystal its record is opened in),
 * the other crystals, what was offered. A line without a row takes no room. */
export function lanesOf(graph: VersionGraph, ref: string, rows: readonly VersionNode[]) {
  const mine = ownLine(graph, ref)?.id;
  const others = graph.versions.filter((l) => l.kind !== "branch" && l.id !== mine).map((l) => l.id);
  const taken = accepted(graph);
  const place = (n: VersionNode) => {
    if (offered(graph, n) || taken.has(n.id)) return others.length + 1;
    return others.indexOf(n.line) + 1;
  };
  const used = [...new Set(rows.map(place))].sort((a, b) => a - b);
  return {
    lane: new Map(rows.map((n) => [n.id, used.indexOf(place(n))])),
    /** Where the words of a row begin. */
    words: FIRST + (Math.max(used.length, 1) - 1) * STEP + GAP,
  };
}

/** Pieces of one line that touch are one piece: nothing is drawn twice, so no place of it is darker. */
function joined(pieces: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [from, to] of pieces.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** rows: those that are seen, from the top. A version behind «Ещё 3» has no row: the line goes on past it. */
export function wayOf(nodes: readonly VersionNode[], lane: ReadonlyMap<string, number>, rows: WayRow[]): Way {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // half a pixel: a line of one pixel is not smeared over two
  const at = new Map(
    rows.map(({ id, y }) => [id, { x: FIRST + (lane.get(id) ?? 0) * STEP + 0.5, y: Math.floor(y) + 0.5 }]),
  );
  /** The nearest row under a version that was hidden. */
  const seen = (id: string) => {
    const been = new Set<string>();
    let one: string | undefined = id;
    while (one && !at.has(one) && !been.has(one)) {
      been.add(one);
      const node = byId.get(one);
      one = node && parentsOf(nodes, node)[0];
    }
    return one === undefined ? undefined : at.get(one);
  };
  const down = new Map<number, [number, number][]>();
  const straight = (x: number, from: number, to: number) => {
    if (to > from) down.set(x, [...(down.get(x) ?? []), [from, to]]);
  };
  const turns = new Set<string>();
  for (const [id, a] of at) {
    const node = byId.get(id);
    for (const [i, parent] of (node ? parentsOf(nodes, node) : []).entries()) {
      const b = seen(parent);
      // clocks of two computers: what stands above is no text of before
      if (!b || b.y <= a.y) continue;
      if (a.x === b.x) {
        straight(a.x, a.y, b.y);
        continue;
      }
      const right = b.x > a.x;
      const bend = right ? BEND : -BEND;
      const round = (sweep: boolean) => `A${BEND} ${BEND} 0 0 ${sweep ? 1 : 0}`;
      if (i) {
        // a joined text: it turns out at its own point and goes down on the side of the other one
        turns.add(`M${a.x} ${a.y}H${b.x - bend}${round(right)} ${b.x} ${a.y + BEND}`);
        straight(b.x, a.y + BEND, b.y);
      } else {
        // down on its own side, and level into the point it left
        straight(a.x, a.y, b.y - BEND);
        turns.add(`M${a.x} ${b.y - BEND}${round(!right)} ${a.x + bend} ${b.y}H${b.x}`);
      }
    }
  }
  const lines = [...down].flatMap(([x, all]) => joined(all).map(([from, to]) => `M${x} ${from}V${to}`));
  const width = Math.max(0, ...[...at.values()].map((p) => p.x)) + STEP;
  return {
    d: [...lines, ...turns].join(""),
    points: [...at].map(([id, p]) => ({ id, ...p })),
    width,
  };
}
