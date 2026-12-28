// A day as a person types it, in the order of the language: «05.11.2026», "11/05/2026". The base keeps «2026-11-05».
const english = (lang: string) => lang.startsWith("en");

/** The day for the base; null: there is no such day, or it is not typed to the end. «05112026» counts too: the digits
 * of a phone have no signs between them. */
export function dayOf(text: string, lang: string): string | null {
  const s = text.trim().replace(/^(\d\d)(\d\d)(\d{4})$/, "$1.$2.$3");
  const [, a, b, year] = s.match(/^(\d\d?)[./-](\d\d?)[./-](\d{4})$/) ?? [];
  const typed = english(lang) ? [year, a, b] : [year, b, a];
  const stored = s.match(/^(\d{4})-(\d\d?)-(\d\d?)$/)?.slice(1);
  const [y = 0, m = 0, d = 0] = (stored ?? typed).map((x) => Number(x ?? 0));
  const at = new Date(Date.UTC(y, m - 1, d));
  const real = y > 99 && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
  return real ? at.toISOString().slice(0, 10) : null;
}

/** A whole day as the base keeps it: neither one typed halfway nor one there is not. */
export const isDay = (value: string) => dayOf(value, "") === value;

/** A stored day as it is typed; what is no day stays as it is. */
export function typedDay(value: string, lang: string): string {
  const [, y, m, d] = value.match(/^(\d{4})-(\d\d)-(\d\d)$/) ?? [];
  if (!y) return value;
  return english(lang) ? `${m}/${d}/${y}` : `${d}.${m}.${y}`;
}
