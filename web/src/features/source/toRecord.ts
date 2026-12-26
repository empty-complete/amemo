// «В запись» (literature 7.1, lit-19): a draft of a new record with the card, the page of the file and the quote. The
// draft lies under its own key (amemo.draft:new:quote:<id>), so a new record begun elsewhere is not overwritten, and
// /new?draft=<id> opens it. The card is the one whose range of pages (part) holds the page, else the only card of the
// whole file; with two candidates none is set and the service decides when the record is saved (cards.holder).
import type { components } from "../../api/schema";
import { draftKey, saveDraft } from "../write/drafts";
import { emptyDraft } from "../write/proposal";
import type { Picked } from "./Selection";

type Obj = components["schemas"]["ObjectView"];
type FileCard = NonNullable<Obj["cards"]>[number];

const span = (part: string): [number, number] | null => {
  const m = part.match(/^(\d+)-(\d+)$/);
  return m ? [Number(m[1]), Number(m[2])] : null;
};

/** The card of a quote on page `page`: the card of a range holding it, else the only card without a range. */
export function cardFor(cards: FileCard[] | undefined, page: number): FileCard | undefined {
  const all = cards ?? [];
  const inside = all.filter((c) => {
    const s = c.part ? span(c.part) : null;
    return !!s && s[0] <= page && page <= s[1];
  });
  if (inside.length) return inside.length === 1 ? inside[0] : undefined;
  const whole = all.filter((c) => !c.part);
  return whole.length === 1 ? whole[0] : undefined;
}

export const quoteDraftKey = (id: string) => draftKey("new", `quote:${id}`);

/** Writes the draft and gives its id for /new?draft=<id>. */
export function quoteDraft(o: Obj, version: { n: number; digest?: string | null }, p: Picked): string {
  const id = Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) =>
    n.toString(16).padStart(8, "0"),
  ).join("");
  const card = cardFor(o.cards, p.page);
  const draft = emptyDraft("note");
  draft.sources = [
    {
      object: o.id,
      object_name: o.original_name,
      object_version: version.n,
      ...(version.digest ? { digest: version.digest } : {}),
      media_type: o.media_type,
      selectors: [{ type: "page", value: String(p.page) }],
      quote: p.text,
      ...(card ? { edition: card.id, edition_label: card.short || card.label } : {}),
    },
  ];
  saveDraft(quoteDraftKey(id), draft);
  return id;
}
