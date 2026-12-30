// The editor of a page behind another tab of amemo. Only the page in front is drawn, so the editor is gone from the
// screen; its text rests as it was typed, and the editor opens on it again with its tab. Looking into another tab is
// not an end, or writing with the source beside would make a version of each look. The tab is closed, or shows another
// page: the text ends as by leaving its page (Sessions.tsx).
import { pageOf, tabs } from "../../app/tabs/store";
import { loadDraft } from "./drafts";
import { HAND } from "./hands";

/** The step of the tab the page stands on (its __TSR_key) → the key of the text. */
const resting = new Map<string, string>();

const stands = (place: string, behind: boolean) => {
  const { tabs: row, front } = tabs.get();
  return row.some((tab) => pageOf(tab).state.__TSR_key === place && !(behind && tab.id === front));
};

/** The page of an open editor goes. True: its tab is only behind another one now. */
export function rest(place: string | undefined, key: string): boolean {
  if (!place || !stands(place, true)) return false;
  resting.set(place, key);
  return true;
}

/** The page of this place is drawn again: its editor was open, and nobody has taken the text since. */
export function rested(place: string | undefined): boolean {
  const key = resting.get(place ?? "");
  if (!key) return false;
  const s = loadDraft(key)?.session;
  return !s || (s.hand === HAND && s.state !== "ended" && s.state !== "written");
}
export const wake = (place: string | undefined) => void resting.delete(place ?? "");

/** The text is on a tab behind the one in front. */
export const rests = (key: string) => [...resting.values()].includes(key);

/** The text is taken up on another page, or another deed ends it: it does not rest any more. */
export function rouse(key: string): boolean {
  const places = [...resting].filter(([, x]) => x === key).map(([place]) => place);
  for (const place of places) resting.delete(place);
  return places.length > 0;
}

/** The texts whose tab is closed or shows another page: they rest no more. */
export const abandoned = (): string[] =>
  [...resting].filter(([place]) => !stands(place, false)).flatMap(([, key]) => (rouse(key) ? [key] : []));
