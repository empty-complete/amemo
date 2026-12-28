// A service that does not know the versions (GET /records/{ref}/versions answers 501 not_ready): the screen draws the
// record's own revisions from its history, one line of them, and «Вернуть этот текст» is an ordinary save.
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import type { ChangeEvent } from "../changes/event";

type View = components["schemas"]["RecordView"];

export const legacyId = (n: number) => `legacy:${n}`;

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
    const agent = e.credit ? e.credit.writer : e.agent;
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
