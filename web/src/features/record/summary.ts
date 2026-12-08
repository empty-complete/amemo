const plain = (s: string) => s.replace(/…$/, "").replace(/\s+/g, " ").trim();

/** «Суть» worth a row: empty when it only repeats the title (quick capture stores the title there). */
export function distinctSummary(title: string, summary: string): string {
  return summary && plain(summary) !== plain(title) ? summary : "";
}
