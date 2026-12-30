// The one word of the grey line that needs the person (FINAL 3.2): a page never has two signs of need. The line of a
// typed text and the exchange that failed come first; the page draws those itself.
import type { components } from "../../api/schema";
import { otherKin } from "../versions/kin";
import { type LinkView, replaces, usable } from "./grouping";

type S = components["schemas"];
type View = S["RecordView"];

export type Need =
  | { is: "away"; at: string; back: boolean }
  | { is: "joined"; into: S["MergeView"] }
  | { is: "replaced"; by: S["LinkedRecord"] }
  | { is: "signature" }
  | { is: "offline"; since: string | null }
  | { is: "proposal"; who: S["VersionPerson"]; at: string }
  | { is: "answer" };

/** A signature that waits for its server, or a new id of the author, needs nothing from the reader. */
export const WRONG = new Set<string>(["bad", "other_id", "revoked", "not_yours"]);

export function needOf(
  view: View,
  now: {
    /** The record cannot be changed without its server; since: the last exchange with it. */
    offline: { since: string | null } | null;
    /** An open question this person may answer. */
    answers: boolean;
    /** This person may bring back a record that is put away. */
    brings: boolean;
    /** Its links, once they are here: one of them names what took its place. */
    links?: readonly LinkView[];
  },
): Need | null {
  const into = view.merge?.into;
  // a record out of use says what became of it, before anything about its text
  if (into) return { is: "joined", into };
  // a draft that would replace it has not done so yet: that one is only a link
  const by = view.status === "superseded" && now.links?.find((l) => replaces(l) && usable(l))?.other;
  if (by) return { is: "replaced", by };
  if (view.away_at) return { is: "away", at: view.away_at, back: now.brings };
  const { check } = view;
  if (check?.mark === "unconfirmed" && WRONG.has(check.why)) return { is: "signature" };
  if (now.offline) return { is: "offline", since: now.offline.since };
  const other = view.versions?.other;
  if (other?.state === "suggested_other")
    return { is: "proposal", who: other.who, at: other.suggested ?? other.head };
  return now.answers ? { is: "answer" } : null;
}

/** at: the version its words open; elsewhere: they open the rows of the other crystals. */
export type OtherText = { at?: string; crystal?: string; step?: "elsewhere" };

/** Another text of the record, which its own words open: a newer one, one that went apart, that of the person's own
 * record, one put away in its crystal, that of a second cloud crystal. Never the one the person decided to leave. */
export function otherText({ versions }: View): OtherText | null {
  const other = versions?.other;
  if (other && !other.kept) {
    const { state, head: at } = other;
    if (state === "retired") return { at, crystal: other.crystal.name };
    const differs = ["newer", "apart_clean", "apart_same", "unknown"];
    if (other.mine) differs.push("mine_newer");
    if (differs.includes(state)) return { at };
  }
  return otherKin(versions) ? { step: "elsewhere" } : null;
}
