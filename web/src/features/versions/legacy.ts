// Until the service answers GET /records/{ref}/versions (plan part 3; today it says 501 not_ready), the screen draws
// the record's own revisions from its history: one line, every revision a dot, comparing by the two texts and
// «Взять эту» as the restore of a revision. Remove this file when part 3 is merged.
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import type { ChangeEvent } from "../changes/event";

type View = components["schemas"]["RecordView"];

export const LEGACY = "legacy:";
export const legacyId = (n: number) => `${LEGACY}${n}`;
export const legacyN = (id: string) => (id.startsWith(LEGACY) ? Number(id.slice(LEGACY.length)) : null);

export function legacyGraph(
  view: View,
  events: ChangeEvent[],
  me: string | null | undefined,
  nameOf: (e: ChangeEvent) => string,
): VersionGraph {
  const revisions = events
    .filter((e) => e.type === "revision" && e.revision != null)
    .sort((a, b) => (b.revision ?? 0) - (a.revision ?? 0));
  const nodes: VersionNode[] = revisions.map((e) => {
    const n = e.revision as number;
    const agent = e.credit?.writer ?? e.agent;
    return {
      id: legacyId(n),
      line: "mine",
      n,
      parents: n > 1 ? [legacyId(n - 1)] : [],
      at: e.at,
      who: { name: agent && agent === me ? null : nameOf(e), others: false },
      current: n === view.revision,
      shared: false,
      merge: false,
      sent: false,
      only_yours: false,
      kept: false,
      has_text: true,
      can: n === view.revision ? [] : ["take"],
    };
  });
  return {
    wanted: null,
    shown: legacyId(view.revision),
    versions: [
      {
        id: "mine",
        ref: view.ref,
        kind: "own",
        crystal: view.crystal ?? null,
        who: null,
        other_device: false,
        head: legacyId(view.revision),
        state: null,
        base: null,
        synced_at: null,
        connection: null,
        answer: null,
        retired: false,
        can: [],
      },
    ],
    nodes,
    next: null,
    shortened: false,
    server: "ok",
  };
}
