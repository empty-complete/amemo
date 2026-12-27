// «Своя версия» leads to the page of the own record: its editor opens at once (spec «Сейчас», «Что видит человек»),
// and one line says what the record is. That page is a new Note (key = ref), so this waits outside of both.

let next: { ref: string; text: string } | null = null;

/** The page of that record opens with its editor; text — the line under the header. */
export function arriveOwn(ref: string, text = "") {
  next = { ref, text };
}

/** Taken once, by the page that opens; null when it was opened any other way. */
export function takeOwn(ref: string): { ref: string; text: string } | null {
  const found = next?.ref === ref ? next : null;
  next = null;
  return found;
}
