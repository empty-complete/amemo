// The places of a record's page where its versions draw. The page is in the first chunk, they come later in one of
// their own (versions/Desk.tsx): the page keeps an empty element for each piece, and the desk puts the pieces in.
import { useState } from "react";
import type { components } from "../../api/schema";

type View = components["schemas"]["RecordView"];

const PLACES = [
  /** The rows, in the panel. */
  "rows",
  /** The card of a phone, over the title. */
  "card",
  /** Before «⋯». */
  "tools",
  /** Under the title of an old version. */
  "line",
  /** The end of the grey line of the present text. */
  "tail",
  /** Under those lines: the question before a deed. */
  "under",
  /** The bar, when the title has gone. */
  "bar",
  /** In the place of a text that is not there. */
  "blank",
] as const;
export type Place = (typeof PLACES)[number];
type Put = (el: HTMLElement | null) => void;
export type Slots = Partial<Record<Place, HTMLElement | null>>;

export function useSlots() {
  const [at, setAt] = useState<Slots>({});
  const [put] = useState(() => {
    const one = (place: Place): Put => {
      return (el) => setAt((was) => (was[place] === el ? was : { ...was, [place]: el }));
    };
    return Object.fromEntries(PLACES.map((place) => [place, one(place)])) as Record<Place, Put>;
  });
  return { at, put };
}

/** What the versions say of the middle of the page. None: the record stands there as it is. */
export type Stand = {
  /** The version; another step has another one. */
  id: string;
  /** Not the text of today: it stands without its links, its folder and its crystal. */
  old: boolean;
  /** The text of an old version. */
  view?: View;
  /** The text it was written from, while the marks are on. */
  base?: View;
  /** There is nothing to read: the place says why. */
  blank?: boolean;
  /** The arrow keys go through the versions: no motion. */
  still?: boolean;
  /** Two of them are joined in the place of the page. */
  joins?: boolean;
};
