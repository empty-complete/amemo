// Where later parts plug into the card screen, each by a file of its own (plan, rule 3.2): no part edits another's.
//
//   card/header/<name>.tsx — a button in the header beside «Верно» and «Править» («В сети» lit-28, «Каталист»
//                            lit-20, the Zotero icon lit-34a);
//   card/blocks/<name>.tsx — a block under the file («Ещё файл» and parts lit-19, one work lit-21, highlights lit-36).
//
// Each file has a default export: a component that takes { card: CardInfo } and renders nothing when it has nothing to
// say. `order` (a number, default 100) sorts the files of one place; then their names.
import type { ComponentType } from "react";
import type { Bib } from "./bib";

/** What a plug-in knows of the card on the screen. */
export type CardInfo = {
  /** The id of the card (the record's UUID). */
  id: string;
  /** atm:<id>, for the addresses of records. */
  ref: string;
  /** The current revision number: the base of a change. */
  revision: number;
  bib: Bib;
  /** The code of the type (article, book … or another CSL type as it came). */
  type: string;
  status: "draft" | "checked";
  /** The card lives in a copy of a cloud crystal: the server sets its status, a machine never writes into it. */
  cloud: boolean;
  /** The files the card holds as its own sources. */
  files: { object: string; version: number; name: string; state: string | null }[];
  /** An attachment of Zotero whose file amemo has not read yet: the state «В Zotero» (spec 9.3). */
  unread: boolean;
};

export type Slot = ComponentType<{ card: CardInfo }>;
type Module = { default: Slot; order?: number };

function sorted(found: Record<string, Module>): Slot[] {
  return Object.entries(found)
    .sort(([a, x], [b, y]) => (x.order ?? 100) - (y.order ?? 100) || a.localeCompare(b))
    .map(([, m]) => m.default);
}

export const headerSlots: Slot[] = sorted(
  import.meta.glob<Module>(["./header/*.tsx", "!./header/*.test.tsx"], { eager: true }),
);
export const blockSlots: Slot[] = sorted(
  import.meta.glob<Module>(["./blocks/*.tsx", "!./blocks/*.test.tsx"], {
    eager: true,
  }),
);
