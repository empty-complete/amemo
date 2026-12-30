// What the person has changed on the cards that are not written yet. It outlives the panel: a folded panel loses no
// word.
import { useSyncExternalStore } from "react";
import { auth } from "../../api/auth";
import type { Offer, Turn } from "./rows";

export type Words = Pick<Offer, "title" | "text" | "crystal" | "folder">;

let cards: ReadonlyMap<string, Partial<Words>> = new Map();
const subs = new Set<() => void>();
const put = (next: typeof cards) => {
  cards = next;
  for (const fn of subs) fn();
};
let generation = auth.generation();
auth.subscribe(() => {
  if (generation === auth.generation()) return;
  generation = auth.generation();
  put(new Map());
});

export const useCard = (id: string) =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    () => cards.get(id),
  );

export const changeCard = (id: string, patch: Partial<Words>) =>
  put(new Map(cards).set(id, { ...cards.get(id), ...patch }));
export function dropCard(id: string) {
  const next = new Map(cards);
  next.delete(id);
  put(next);
}

/** The card that comes into the list just now: it is brought into view whole. pressed: by a press, so the cursor goes
 * to it. */
let fresh: { id: string; pressed: boolean } | null = null;
export function comes(id: string, pressed = false) {
  fresh = { id, pressed };
}
export function takeFresh(id: string) {
  const found = fresh?.id === id ? fresh : null;
  if (found) fresh = null;
  return found;
}

/** Words of the talk that become a record stand on a card; an answer written down has none, it was read already. */
export const isNote = (offer?: Offer | null) => offer?.how === "said" || offer?.how === "folded";
/** What waits for a press and is no note: a check, a search, kinds of records. */
export const isDeed = (offer?: Offer | null) => !!offer && !isNote(offer) && offer.how !== "answer";

/** The card under a question: what the service offers, with the changes of the person over it. */
export function cardOf({ offer }: Turn, own?: Partial<Words>): Offer | null {
  if (!offer || !isNote(offer)) return null;
  return offer.state === "offered" ? { ...offer, ...own } : offer;
}

/** A card stands under an answer: then the deeds of the answer are in its menu and not beside him. */
export const overOf = ({ offer }: Turn) => isNote(offer) || isDeed(offer);

/** The first line goes when it is a heading and says the title. */
export function withoutTitle(text: string, title: string) {
  const [first = "", ...rest] = text.split("\n");
  const same =
    first
      .replace(/^#{1,6}\s+/, "")
      .trim()
      .toLowerCase() === title.toLowerCase();
  return title && same && /^#{1,6}\s/.test(first) ? rest.join("\n").trimStart() : text;
}
