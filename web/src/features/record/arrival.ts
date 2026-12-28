// «Своя версия» leads to the page of the own record, and its editor opens at once (spec «Сейчас», «Что видит человек»).
// That page is new (its key is the record), so this waits outside of both. A value of a thing pressed in writing leads
// to its own record the same way, with the caret in the value, and «Объединить…» over the versions of a record leads to
// its page with the joining open.

/** Where the caret begins, or what opens instead of the editor. */
export type Arrival = "text" | "value" | "join";

type Correction = { ref: string; revision: number; sources: Record<string, unknown>[] };
let correction: Correction | null = null;
let next: { ref: string; at: Arrival } | null = null;

export function arriveCorrection(value: Correction) {
  arriveOwn(value.ref);
  correction = value;
}

export function takeCorrection(ref: string) {
  const found = correction?.ref === ref ? correction : null;
  correction = null;
  return found;
}

/** The page of that record opens with its editor, or with the joining. */
export function arriveOwn(ref: string, at: Arrival = "text") {
  correction = null;
  next = { ref, at };
}

/** Taken once, by the page that opens; null when it was opened any other way. */
export function takeOwn(ref: string): Arrival | null {
  const found = next?.ref === ref ? next.at : null;
  next = null;
  return found;
}
