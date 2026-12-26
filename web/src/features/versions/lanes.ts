// The picture of the versions of one record, row by row (screen «Версии»): every version (line) keeps its own column,
// mine is always the first; every row draws only its own small part, so the list can be paged and read as a list.
// An edge from a dot to its parent runs in the child's column when the child's line starts there (a fork) and in
// the parent's column when it joins another line (a merge). Own code: nothing taken from other programs.
import type { VersionLine, VersionNode } from "../../api/queries/versions";

/** A row of the list: a dot, or an event of the old history (a check, a status, a folder, a link) without a dot. */
export type Row =
  /** folded: dots hidden right below this one; its edge to the next shown dot is dotted */
  | { kind: "node"; node: VersionNode; folded?: number }
  | { kind: "event"; id: string; at: string; text: string }
  /** «ещё N»: the hidden dots of a run, by the id of its newest dot */
  | { kind: "fold"; id: string; line: string; count: number };

export interface Lane {
  line: string;
  col: number;
  /** 0 — mine (the accent colour); 1…5 — the lane tokens --lane-1…5 */
  tone: number;
}

export interface Seg {
  col: number;
  part: "full" | "top" | "bottom";
  dotted?: boolean;
}

/** A bend: "top" — from the top edge in column `from` into the dot in column `to`; "bottom" — from the dot in
 * column `to` down into column `from`, which then runs to the bottom edge. */
export interface Bend {
  from: number;
  to: number;
  at: "top" | "bottom";
}

export interface RowGraph {
  segs: Seg[];
  bends: Bend[];
  dot: { col: number; shape: "dot" | "ring" | "diamond" } | null;
  /** The parent is not in the list (an earlier page or a revision this login cannot read): a short open stub. */
  open: boolean;
}

export interface Layout {
  lanes: Lane[];
  /** Lines beyond the limit: their dots are left out of the list («Ещё ветки»). */
  hidden: string[];
  rows: Row[];
  graph: RowGraph[];
  /** Columns in use, for the width of the picture. */
  width: number;
}

/** Lines in the order of the screen: mine first, then as the service sent them. */
function ordered(lines: VersionLine[]): VersionLine[] {
  return [...lines.filter((l) => l.kind === "own"), ...lines.filter((l) => l.kind !== "own")];
}

export function layout(lines: VersionLine[], rows: Row[], maxLanes: number): Layout {
  const order = ordered(lines);
  const shownLines = order.slice(0, Math.max(1, maxLanes));
  const hidden = order.slice(shownLines.length).map((l) => l.id);
  let tone = 0;
  const lanes: Lane[] = shownLines.map((l, col) => ({
    line: l.id,
    col,
    tone: l.kind === "own" ? 0 : (tone++ % 5) + 1,
  }));
  const colOf = new Map(lanes.map((l) => [l.line, l.col]));
  // the dots of hidden lines are left out; the events stay
  const kept = rows.filter((r) => r.kind === "event" || colOf.has(r.kind === "fold" ? r.line : r.node.line));
  const rowOf = new Map<string, number>();
  kept.forEach((r, i) => {
    if (r.kind === "node") rowOf.set(r.node.id, i);
  });
  const graph: RowGraph[] = kept.map((r) => ({
    segs: [],
    bends: [],
    dot:
      r.kind === "node"
        ? {
            col: colOf.get(r.node.line) ?? 0,
            shape: r.node.merge ? "diamond" : r.node.current ? "ring" : "dot",
          }
        : null,
    open: false,
  }));
  const seg = (row: number, s: Seg) => {
    const g = graph[row];
    if (!g || g.segs.some((x) => x.col === s.col && x.part === s.part)) return;
    // a full segment covers the halves
    if (s.part === "full") g.segs = g.segs.filter((x) => x.col !== s.col);
    else if (g.segs.some((x) => x.col === s.col && x.part === "full")) return;
    g.segs.push(s);
  };
  kept.forEach((r, rc) => {
    if (r.kind !== "node") return;
    const n = r.node;
    const cc = colOf.get(n.line) ?? 0;
    const folded = (r.folded ?? 0) > 0;
    n.parents.forEach((pid, i) => {
      const rp = rowOf.get(pid);
      const parentRow = rp === undefined ? undefined : kept[rp];
      if (rp === undefined || rp <= rc || !parentRow || parentRow.kind !== "node") {
        // the parent is on another page, hidden or unreadable: the first parent leaves an open stub
        if (i === 0) {
          const g = graph[rc];
          if (g) g.open = true;
          seg(rc, { col: cc, part: "bottom", dotted: true });
        }
        return;
      }
      const cp = colOf.get(parentRow.node.line) ?? 0;
      // a fork runs in the child's column, a merge in the parent's
      const k = cc === cp ? cc : i === 0 ? cc : cp;
      if (k === cc) seg(rc, { col: cc, part: "bottom", dotted: folded && i === 0 });
      else graph[rc]?.bends.push({ from: k, to: cc, at: "bottom" });
      for (let row = rc + 1; row < rp; row++) seg(row, { col: k, part: "full", dotted: folded && i === 0 });
      if (k === cp) seg(rp, { col: cp, part: "top" });
      else graph[rp]?.bends.push({ from: k, to: cp, at: "top" });
    });
  });
  return { lanes, hidden, rows: kept, graph, width: Math.max(1, lanes.length) };
}

/** The pieces of one row for drawing: x of a column and y of the dot, in px. */
export const GEOM = { gap: 14, pad: 9, dotY: 20, bendTo: 14 } as const;
export const xOf = (col: number) => GEOM.pad + col * GEOM.gap;
