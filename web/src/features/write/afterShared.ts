// What no save of a shared text («Вместе») takes: a value of the thing is a record of its own, and a bibliography typed
// before the text opened has lines that never leave this computer. Both go after the text, as an edit of this person.
import type { QueryClient } from "@tanstack/react-query";
import { same } from "../live/fields";
import { readRecord } from "./afterOwnSaves";
import type { From } from "./land";
import { type Draft, fromPayload, type Template } from "./proposal";

export const goesAlone = ({ card, facts }: Pick<Draft, "card" | "facts">) => !!card || !!facts?.length;

/** The revision a typed bibliography began over, once another has changed the bibliography since (now): the service
 * joins the two line by line from there. null: it goes over what stands now. */
export const cardBegan = (typed: Draft, start: From | undefined, now: Record<string, unknown>) =>
  typed.card && start && ["bib", "bib_en"].some((key) => !same(now[key], start.payload[key])) ? start : null;

/** The record as it is written now with that alone over it, and the revision it goes over; null: nobody answered. */
export async function overShared(
  qc: QueryClient,
  ref: string,
  typed: Draft,
  { start, formOf }: { start?: From; formOf: (kind: string) => Template | undefined },
): Promise<{ draft: Draft; base: { id: string; n: number } } | null> {
  const now = await readRecord(qc, ref).catch(() => null);
  if (!now) return null;
  const payload = now.payload as Record<string, unknown>;
  const { id, n } = cardBegan(typed, start, payload) ?? { id: now.revision_id ?? "", n: now.revision };
  const form = formOf(String(payload.kind ?? payload.entity_class ?? "note"));
  const draft = fromPayload(payload, form, typed.target);
  return { draft: { ...draft, card: typed.card, facts: typed.facts, revision: n }, base: { id, n } };
}
