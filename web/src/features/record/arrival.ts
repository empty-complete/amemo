// «Своя версия» leads to the page of the own record, and its editor opens at once (spec «Сейчас», «Что видит человек»).
// That page is new (its key is the record), so this waits outside of both. A value of a thing pressed in writing leads
// to its own record the same way, with the caret in the value.

/** Where the caret begins. */
export type Arrival = "text" | "value";

let next: { ref: string; at: Arrival } | null = null;

/** The page of that record opens with its editor. */
export function arriveOwn(ref: string, at: Arrival = "text") {
  next = { ref, at };
}

/** Taken once, by the page that opens; null when it was opened any other way. */
export function takeOwn(ref: string): Arrival | null {
  const found = next?.ref === ref ? next.at : null;
  next = null;
  return found;
}
