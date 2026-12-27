const plain = (s: string) => s.replace(/…$/, "").replace(/\s+/g, " ").trim();

/** The same words, spaces and the last dot aside: a text that only repeats another one is shown once. */
export const sameText = (a: string, b: string) => plain(a).replace(/\.$/, "") === plain(b).replace(/\.$/, "");

/** «Суть» worth a row: empty when it only repeats the title (quick capture stores the title there). */
export function distinctSummary(title: string, summary: string): string {
  return summary && plain(summary) !== plain(title) ? summary : "";
}
