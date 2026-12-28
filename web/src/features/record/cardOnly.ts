import type { components } from "../../api/schema";

type View = components["schemas"]["RecordView"];

/** The parts of a record a person writes that the card screen does not show. */
const OWN_PARTS = [
  "body",
  "summary_plain",
  "description",
  "content",
  "tags",
  "attachments",
  "about",
  "aliases",
  "codes",
  "qualifiers",
  "basis",
  "derived_from",
  "scope",
  "valid_from",
  "valid_to",
  "external_ids",
  "edition_of",
];

const filled = (v: unknown): boolean =>
  v != null &&
  v !== "" &&
  !(Array.isArray(v) && v.length === 0) &&
  !(typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);

/** The person's own service: the card addresses (/documents/…) are off on a team server and in a shared service. */
export const ownService = (s: { owner?: boolean; role?: unknown } | undefined) => !!s?.owner && !s.role;

/** A record of kind document opens as the card screen alone only when that screen shows all of it: a text, a quote, a
 * tag or another part a person wrote keeps the note, and the card is drawn inside it (lit-18, «Не сломать»). `open` —
 * that screen is open now: «Ещё файл» on it joins the spare card of the file, whose name becomes another name of this
 * record, and the answer of the press must not go away with the screen. */
export function cardOnly(view: View, open: boolean): boolean {
  const p = view.payload as Record<string, unknown>;
  // a card joined into another has none of its own any more: its page says where it went
  if (p.kind !== "document" || view.merge?.into) return false;
  if (OWN_PARTS.some((k) => !(open && k === "aliases") && filled(p[k]))) return false;
  return !view.sources.some((s) => s.quote) && !view.attachments?.length;
}
