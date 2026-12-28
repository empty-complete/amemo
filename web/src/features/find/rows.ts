// A row of the search window: what a thing is called, what stands at its right end and where it leads.
import type { IconName } from "../../ui/icons";
import type { Chip, FilterOf } from "./chips";
import type { Page } from "./go";

export interface Row {
  id: string;
  icon: IconName | "catalyst";
  name: string;
  /** The place in the text, when the words are not in the name. */
  line?: { text: string; marks: number[][] };
  /** The right end; slim: the one thing a phone has room for. */
  side?: string;
  slim?: string;
  /** Another tab shows this page: said at the right end before everything else. */
  there?: boolean;
  /** The key that does the same. */
  key?: string;
  /** A switch that is on, or a chosen filter. */
  on?: boolean;
  off?: boolean;
  /** A page of its own: it can be opened beside. */
  page?: Page;
  /** A page that is made at the press: a draft. */
  make?: () => Page;
  /** A deed; opens — it shows a window, not a change. */
  run?: () => void;
  opens?: boolean;
  /** «Ещё записи»: the page of results. */
  every?: boolean;
  /** «Сбросить фильтры», «Искать во всём». */
  wide?: boolean;
  /** «Сбросить фильтры» under the five kinds. */
  clear?: boolean;
  /** One of the five kinds: a press shows its values. */
  into?: FilterOf;
  /** A value: a press puts it on or takes it off. */
  chip?: Chip;
}
export interface Group {
  id: string;
  /** Without a name: the thing typed whole, the rows of a chosen section. */
  name?: string;
  /** What can be done instead: under a line of its own. */
  last?: boolean;
  rows: Row[];
}
