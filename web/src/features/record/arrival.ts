// «Своя версия» leads to the page of the own record, and its editor opens at once (spec «Сейчас», «Что видит человек»).
// That page is new (its key is the record), so this waits outside of both.

let next: string | null = null;

/** The page of that record opens with its editor. */
export function arriveOwn(ref: string) {
  next = ref;
}

/** Taken once, by the page that opens; false when it was opened any other way. */
export function takeOwn(ref: string): boolean {
  const found = next === ref;
  next = null;
  return found;
}
