// The fold of the screen «Версии», made here and not by the service: a run of more than three ordinary dots of one
// line shows its newest dot and a row «ещё N» that opens the run. A dot the address names is never hidden, and its
// run opens by itself. The newest dot of a closed run points past the hidden ones, so its line stays whole.
import type { VersionNode } from "../../api/queries/versions";
import type { Row } from "./lanes";

const RUN = 3;

/** A dot a person reads apart from its neighbours: never folded. */
const marked = (n: VersionNode) =>
  n.current || n.shared || n.merge || n.sent || n.kept || !!n.proposal || n.parents.length > 1;

/** The rows of the list: dots, with the hidden ones of each closed run replaced by one fold row. `keep` — dots that
 * must be seen (the address); `opened` — runs the person opened, by the id of their newest dot. */
export function foldRows(nodes: VersionNode[], keep: Set<string>, opened: Set<string>): Row[] {
  const runs: VersionNode[][] = [];
  let run: VersionNode[] = [];
  const close = () => {
    if (run.length) runs.push(run);
    run = [];
  };
  for (const n of nodes) {
    if (marked(n)) {
      close();
      runs.push([n]);
    } else if (run.length && run[0]?.line !== n.line) {
      close();
      run = [n];
    } else run.push(n);
  }
  close();
  const hidden = new Map<string, VersionNode>();
  const out: Row[] = [];
  for (const r of runs) {
    const head = r[0] as VersionNode;
    const fold = r.length > RUN && !opened.has(head.id) && !r.some((n) => keep.has(n.id));
    if (!fold) {
      for (const n of r) out.push({ kind: "node", node: n });
      continue;
    }
    const rest = r.slice(1);
    for (const n of rest) hidden.set(n.id, n);
    out.push({ kind: "node", node: head, folded: rest.length });
    out.push({ kind: "fold", id: head.id, line: head.line, count: rest.length });
  }
  // a parent that is hidden is replaced by the first ancestor that is not
  const resolve = (id: string): string => {
    let at = id;
    for (let i = 0; i < 10_000 && hidden.has(at); i++) at = hidden.get(at)?.parents[0] ?? at;
    return at;
  };
  return out.map((r) =>
    r.kind === "node" && r.node.parents.some((p) => hidden.has(p))
      ? { ...r, node: { ...r.node, parents: r.node.parents.map(resolve) } }
      : r,
  );
}
