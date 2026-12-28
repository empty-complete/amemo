// What the graph of versions says to a reader (FINAL 6): my line, the version of today, and the one a version is
// compared with. Pure: the service gives the nodes and their parents.
import type { VersionGraph, VersionLine, VersionNode } from "../../api/queries/versions";

type Nodes = readonly VersionNode[];
const byId = (nodes: Nodes, id: string | null | undefined) => nodes.find((n) => n.id === id);

/** A revision that only changed the form is no version: a reader sees the one before it. */
export function visible(nodes: Nodes, id: string | null | undefined): VersionNode | undefined {
  let at = byId(nodes, id);
  for (let step = 0; at?.technical && step <= nodes.length; step++) {
    const before = byId(nodes, at.parents[0]);
    // the first revision may be one too, and the page of the answer may end here
    if (!before) return at;
    at = before;
  }
  return at;
}

/** The line of the opened record: my own one, or the one of a crystal when its record is opened. */
export const ownLine = (graph: VersionGraph, ref: string): VersionLine | undefined =>
  graph.versions.find((l) => l.ref === ref && l.kind !== "branch") ?? graph.versions[0];

/** Every version the given one comes from, itself among them. */
function ancestry(nodes: Nodes, id: string | undefined): Set<string> {
  const all = new Set<string>();
  const queue = id ? [id] : [];
  for (let at = queue.pop(); at; at = queue.pop()) {
    if (all.has(at)) continue;
    all.add(at);
    queue.push(...(byId(nodes, at)?.parents ?? []));
  }
  return all;
}

/** The nearest text a proposal has in common with its crystal. */
function common(nodes: Nodes, node: VersionNode, head: string | undefined): VersionNode | undefined {
  const there = ancestry(nodes, head);
  const seen = new Set<string>();
  const queue = [...node.parents];
  for (let at = queue.shift(); at; at = queue.shift()) {
    if (there.has(at)) return byId(nodes, at);
    if (seen.has(at)) continue;
    seen.add(at);
    queue.push(...(byId(nodes, at)?.parents ?? []));
  }
  return undefined;
}

/** The version the chosen one is compared with (6.5): a proposal, also a declined one, with the last text it has in
 * common with its crystal, so that what others wrote since is not marked as its author's; a version of another line
 * with my present one; any other with the one before it. */
export function baseOf(graph: VersionGraph, nodes: Nodes, node: VersionNode, ref: string) {
  const line = graph.versions.find((l) => l.id === node.line);
  const mine = ownLine(graph, ref);
  const before = visible(nodes, node.parents[0]);
  if (node.proposal || node.event?.kind === "declined" || line?.kind === "branch") {
    const home = graph.versions.find((l) => l.kind === "cloud" && l.crystal?.id === line?.crystal?.id);
    return visible(nodes, common(nodes, node, home?.head)?.id) ?? before;
  }
  if (line && mine && line.id !== mine.id) return visible(nodes, mine.head);
  return before;
}
