// Which rows the list of versions has (FINAL 6.2, 6.3): every version a person can tell from its neighbours, the
// ordinary ones of a long run behind «Ещё 3 ⌄». Pure: the service gives the nodes, newest first.
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import { visible } from "./tree";

/** So many ordinary versions stand one after another, and so many that wait for an answer. */
const RUN = 3;
const WAITING = 5;

export type VersionRow = { node: VersionNode } | { fold: VersionNode[] };

/** The versions the lines show as their present ones: a technical revision may lie above each. */
const presents = (graph: VersionGraph) =>
  new Set(graph.versions.flatMap((l) => visible(graph.nodes, l.head)?.id ?? []));

/** Revisions that changed no text: they stand under «Другие изменения». */
export function technical(graph: VersionGraph): VersionNode[] {
  const now = presents(graph);
  return graph.nodes.filter((n) => n.technical && !now.has(n.id));
}

/** shown: the versions the person has chosen or unfolded in this visit. */
export function rowsOf(graph: VersionGraph, shown: ReadonlySet<string>): VersionRow[] {
  const now = presents(graph);
  const nodes = graph.nodes.filter((n) => !n.technical || now.has(n.id));
  const late = new Set(nodes.filter((n) => n.proposal).flatMap((n, i) => (i < WAITING ? [] : n.id)));
  const plain = (n: VersionNode) =>
    !n.proposal && !now.has(n.id) && !n.merge && n.parents.length < 2 && n.event?.kind !== "created";
  const rows: VersionRow[] = [];
  let run: VersionNode[] = [];
  const close = () => {
    const usual = run.filter((n) => !late.has(n.id));
    // the newest of a long run stays in sight, the rest is one row
    const seen = new Set((usual.length > RUN ? usual.slice(0, 1) : usual).map((n) => n.id));
    const fold = run.filter((n) => !seen.has(n.id));
    rows.push(...run.filter((n) => seen.has(n.id)).map((node) => ({ node })));
    if (fold.length) rows.push({ fold });
    run = [];
  };
  for (const [i, node] of nodes.entries()) {
    const hides = i > 0 && !shown.has(node.id) && (late.has(node.id) || plain(node));
    if (!hides) close();
    if (hides) run.push(node);
    else rows.push({ node });
  }
  close();
  return rows;
}
