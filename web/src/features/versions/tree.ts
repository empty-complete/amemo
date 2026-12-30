// What the graph of versions says to a reader (FINAL 6): my line, the version of today, and the one a version is
// compared with. Pure: the service gives the nodes and their parents.
import type { VersionGraph, VersionLine, VersionNode } from "../../api/queries/versions";

type Nodes = readonly VersionNode[];
const byId = (nodes: Nodes, id: string | null | undefined) => nodes.find((n) => n.id === id);

/** The versions the given one was written from, that of its own line first. An older server names none: then it is the
 * one before it on its line. */
export function parentsOf(nodes: Nodes, node: VersionNode): readonly string[] {
  if (node.parents?.length) return node.parents;
  const before = nodes.find((n) => n.line === node.line && n.n < node.n);
  return before ? [before.id] : [];
}

/** A revision that only changed the form is no version: a reader sees the one before it. */
export function visible(nodes: Nodes, id: string | null | undefined): VersionNode | undefined {
  let at = byId(nodes, id);
  for (let step = 0; at?.technical && step <= nodes.length; step++) {
    const before = byId(nodes, parentsOf(nodes, at)[0]);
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
    const node = byId(nodes, at);
    if (node) queue.push(...parentsOf(nodes, node));
  }
  return all;
}

/** The nearest text a proposal has in common with its crystal. */
function common(nodes: Nodes, node: VersionNode, head: string | undefined): VersionNode | undefined {
  const there = ancestry(nodes, head);
  const seen = new Set<string>();
  const queue = [...parentsOf(nodes, node)];
  for (let at = queue.shift(); at; at = queue.shift()) {
    if (there.has(at)) return byId(nodes, at);
    if (seen.has(at)) continue;
    seen.add(at);
    const older = byId(nodes, at);
    if (older) queue.push(...parentsOf(nodes, older));
  }
  return undefined;
}

/** A text somebody offered to the crystal of a record and that is not in it: it waits, or was not accepted. */
export const offered = (graph: VersionGraph, node: VersionNode) =>
  !!node.proposal ||
  node.event?.kind === "declined" ||
  graph.versions.find((l) => l.id === node.line)?.kind === "branch";

/** The version the chosen one is compared with (6.5): the one it was written from, on its own line, so that the marks
 * always say what this very step did; a joined one with the side that joined. A proposal, also a declined one, with
 * the last text it has in common with its crystal: what others wrote since is not marked as its author's. */
export function baseOf(graph: VersionGraph, nodes: Nodes, node: VersionNode) {
  const before = visible(nodes, parentsOf(nodes, node)[0]);
  if (!offered(graph, node)) return before;
  const line = graph.versions.find((l) => l.id === node.line);
  const home = graph.versions.find((l) => l.kind === "cloud" && l.crystal?.id === line?.crystal?.id);
  return visible(nodes, common(nodes, node, home?.head)?.id) ?? before;
}
