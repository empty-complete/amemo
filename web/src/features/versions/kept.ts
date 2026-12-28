// What was chosen in a joining that is not saved (FINAL 7), by the record whose page joins. It stays in this window
// also after the record is left: a text of one's own may be among the choices, and one fits only the same two texts.
import type { VersionChoice, VersionPlace } from "../../api/queries/versions";

export type Take = VersionChoice["take"];
export interface Picked {
  take: Take;
  /** «Свой текст». */
  text?: string;
  /** The two texts of the place when it was chosen: a choice stays only while they are the same. */
  mine: string | null;
  other: string | null;
}
export type Choices = Record<string, Picked>;

const kept = new Map<string, Choices>();

export const keptOf = (page: string): Choices => kept.get(page) ?? {};
export const keepChoices = (page: string, choices: Choices) => void kept.set(page, choices);
/** The window as it was at its start (tests). */
export const forgetChoices = () => kept.clear();

/** A place without the end of its id, «~<digest>»: it is the same one when only the texts around it moved. */
const bare = (id: string) => id.replace(/~[^~]*$/, "");
const placeKey = (id: string, at: Pick<Picked, "mine" | "other">) =>
  JSON.stringify([bare(id), at.mine, at.other]);

/** The choices that fit these places: the same place and the same two texts. */
export function keptChoices(old: Choices, places: readonly VersionPlace[]): Choices {
  const known = new Map(Object.entries(old).map(([id, c]) => [placeKey(id, c), c]));
  return Object.fromEntries(
    places.flatMap((p) => {
      const found = known.get(placeKey(p.id, p));
      return found ? [[p.id, found]] : [];
    }),
  );
}

/** All that was chosen but for this place. */
export const without = (old: Choices, x: VersionPlace): Choices =>
  Object.fromEntries(Object.entries(old).filter(([id, c]) => placeKey(id, c) !== placeKey(x.id, x)));

/** What was typed last at this place, also while other texts stood there. */
export const typedAt = (old: Choices, x: VersionPlace): string | undefined =>
  Object.entries(old)
    .filter(([id, c]) => bare(id) === bare(x.id) && c.text)
    .at(-1)?.[1].text;
