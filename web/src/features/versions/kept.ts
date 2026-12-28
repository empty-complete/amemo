// What was chosen in a joining that is not saved (FINAL 7), by the record whose page joins. It lies in this browser
// with each choice and each letter, as every typed text does (write/drafts.ts), and outlives the page and the window:
// a text of one's own may be among the choices. One fits only the same two texts.
import { useMemo, useSyncExternalStore } from "react";
import type { VersionChoice, VersionPlace } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { draftMark, dropDraft, JOINING, keysOf, onTexts, saveText } from "../write/drafts";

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

export interface Kept {
  /** The last choice, ms. */
  at: number;
  /** The two versions that were laid together then. */
  heads: components["schemas"]["VersionHeads"];
  choices: Choices;
  /** The choices of a joining that is written: they wait for its «Отменить». */
  saved?: Choices;
  /** For its row in «Черновики»: the name of the record, and how it was begun. draft: what is typed with what was saved
   * since; taken: from the taken text; none: two versions. */
  title?: string;
  way?: "draft" | "taken";
  /** It is written: what is left was chosen for other texts, and nobody goes on with it. */
  over?: true;
  /** Put away in «Черновики», ms. */
  away?: number;
}

/** by: who chooses (drafts.authorOf); two people of one browser do not see the texts of each other. */
export const joinKey = (page: string, by: string) => `${JOINING}${page}${by && `:${by}`}`;

const parse = (mark: string | null): Kept | null => {
  try {
    return mark ? (JSON.parse(mark) as Kept) : null;
  } catch {
    return null;
  }
};
const save = (key: string, kept: Kept) =>
  Object.keys({ ...kept.choices, ...kept.saved }).length
    ? saveText(key, JSON.stringify(kept))
    : dropDraft(key);

/** What lies under a key now, also after a choice in another window. */
export function useKept(key: string): Kept | null {
  const mark = useSyncExternalStore(
    onTexts,
    () => draftMark(key),
    () => null,
  );
  return useMemo(() => parse(mark), [mark]);
}

export const keepChoices = (
  key: string,
  heads: Kept["heads"],
  choices: Choices,
  how: Pick<Kept, "title" | "way"> = {},
) => save(key, { at: Date.now(), heads, choices, ...how });

/** What became of a joining that was sent: written, or taken back. */
export type Settle = (written: boolean) => void;

/** The joining made with these choices, held until its toast is over: another window may have dropped the copy.
 * Written, its choices wait for «Отменить», and what was chosen for other texts stays. Taken back, it is begun and not
 * finished again, in «Черновики» too. */
export function settleChoices(key: string, made: Choices): Settle {
  const kept = parse(draftMark(key));
  const done = new Set(Object.entries(made).map(([id, c]) => placeKey(id, c)));
  return (written) => {
    if (!kept) return;
    const now = parse(draftMark(key));
    const rest = Object.entries(now?.choices ?? {}).filter(([id, c]) => !done.has(placeKey(id, c)));
    const choices = Object.fromEntries(rest);
    if (written) return save(key, { ...(now ?? kept), choices, saved: made, over: true });
    // begun anew meanwhile over other texts: that one stays, with these choices
    const was = now && !now.over ? now : kept;
    save(key, { ...was, choices: { ...choices, ...made }, saved: undefined, over: undefined });
  };
}

/** No toast of a window that is gone takes a joining back. */
export function forgetSaved() {
  for (const key of keysOf(JOINING)) {
    const kept = parse(draftMark(key));
    if (kept?.saved) save(key, { ...kept, saved: undefined });
  }
}
forgetSaved();

/** A place without the end of its id, «~<digest>»: it is the same one when only the texts around it moved. */
const bare = (id: string) => id.replace(/~[^~]*$/, "");
function placeKey(id: string, at: Pick<Picked, "mine" | "other">) {
  return JSON.stringify([bare(id), at.mine, at.other]);
}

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
