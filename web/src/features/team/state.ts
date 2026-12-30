// The state of a connected team crystal as the screens show it (plan 2026-12-14-amemo-crystal-sync, «(d) Состояния»):
// one state, one icon, one sentence, and what the person can do. «Everything is sent and received» is shown only for
// in_sync with nothing waiting or refused; any other answer of the service is its own state.
import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { q } from "../../api/queries";
import { type SyncRecord, teamQ } from "../../api/queries/team";
import type { components } from "../../api/schema";
import type { IconName } from "../../ui/icons";

export type Remote = components["schemas"]["CrystalRemote"];
export type Crystal = components["schemas"]["Crystal"];

export type LinkState =
  | "in_sync"
  | "rejected"
  | "pending"
  | "exchanging"
  | "waiting"
  | "partial"
  | "offline"
  | "revoked"
  | "other_server"
  | "history_changed"
  | "format_newer"
  | "conflict"
  | "detached"
  | "ontology_changed"
  | "off";

export function linkState(r: Remote): LinkState {
  if (r.state === "detached") return "detached";
  // a crystal in brief has no exchange, but a closed access is told there too: «Подключить» lets it in again
  if (!r.sync) return r.state === "revoked" ? "revoked" : "off";
  if (r.busy) return "exchanging";
  if (!r.state) return "waiting";
  // in_sync with records still waiting to go is not «everything is sent»: the exchange has work left
  if (r.state === "in_sync" && (r.parked > 0 || r.lost > 0)) return "partial";
  // Refused records can also count as unsent, but the next exchange alone will not send them.
  if (r.state === "in_sync" && r.rejected > 0) return "rejected";
  if (r.state === "in_sync" && r.unsent > 0) return "pending";
  return r.state;
}

/** Icon and tone of each state; the tone only helps, the words carry the meaning. */
export const LOOK: Record<LinkState, [IconName, "ok" | "wait" | "bad" | "quiet"]> = {
  in_sync: ["check", "ok"],
  rejected: ["warn", "wait"],
  pending: ["upload", "wait"],
  exchanging: ["refresh", "wait"],
  waiting: ["clock", "wait"],
  partial: ["warn", "wait"],
  offline: ["cloudOff", "quiet"],
  revoked: ["shield", "wait"],
  other_server: ["warn", "wait"],
  history_changed: ["warn", "wait"],
  format_newer: ["warn", "wait"],
  conflict: ["warn", "wait"],
  detached: ["shield", "wait"],
  ontology_changed: ["warn", "wait"],
  off: ["pause", "quiet"],
};

/** States in which the exchange waits for the person: connect again, update amemo. */
export const STOPPED: LinkState[] = [
  "revoked",
  "other_server",
  "history_changed",
  "format_newer",
  "detached",
];

/** What changing an existing record of this crystal needs, and why it cannot now: null — it can. */
export type WriteGate = { read: boolean; create: string | null; change: string | null };

/** Writing in a crystal: a reader writes nothing (no write actions at all); revoked or detached — nothing new;
 * without the server — new records yes, changes of records the server knows no (they go through the server). */
export function writeGate(remote: Remote | null | undefined): WriteGate {
  if (!remote) return { read: false, create: null, change: null };
  const state = linkState(remote);
  if (remote.role === "reader") return { read: true, create: "reader", change: "reader" };
  if (state === "revoked" || state === "detached") return { read: false, create: state, change: state };
  if (state === "off") return { read: false, create: null, change: null };
  const online = ["in_sync", "rejected", "pending", "partial", "exchanging", "waiting"].includes(state);
  return { read: false, create: null, change: online ? null : "needs_server" };
}

/** The crystals of the base and the remote of each connected one. */
export function useCrystalList() {
  const list = useQuery(q.crystals());
  return list.data?.crystals ?? [];
}

/** The remote of the crystal a record lives in; null — a personal crystal. */
export function useRemoteOf(crystalId: string | null | undefined): {
  crystal?: Crystal;
  remote: Remote | null;
} {
  const crystals = useCrystalList();
  const crystal = crystalId ? crystals.find((c) => c.id === crystalId) : undefined;
  return { crystal, remote: crystal?.remote ?? null };
}

/** Records not in the ordinary state, of every connected crystal with synchronisation on: ref → state. */
export function useSyncMarks(): Map<string, SyncRecord & { crystal: string }> {
  const crystals = useCrystalList();
  const team = crystals.filter((c) => c.remote?.sync);
  const results = useQueries({ queries: team.map((c) => teamQ.records(c.id)) });
  const stamp = results.map((r) => r.dataUpdatedAt).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stamp changes with every answer of the queries
  return useMemo(() => {
    const out = new Map<string, SyncRecord & { crystal: string }>();
    results.forEach((r, i) => {
      const id = team[i]?.id;
      if (!id) return;
      for (const rec of r.data?.records ?? []) out.set(rec.ref, { ...rec, crystal: id });
    });
    return out;
  }, [stamp, team.length]);
}

/** Team crystals a person may publish into: synchronisation on, a role that writes, access not revoked. */
export function publishTargets(crystals: Crystal[], held: readonly string[] = []): Crystal[] {
  // net-2: a crystal that already holds a version of the record is not offered; a reader's crystal never is
  return crystals.filter((c) => c.remote?.sync && !writeGate(c.remote).create && !held.includes(c.id));
}
