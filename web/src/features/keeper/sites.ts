// The name of a site as a person types it. An address pasted whole keeps only its name; the service keeps a name in
// other letters coded (xn--…, RFC 3492), so it is read back here.
const NAME = /^[a-zа-яё0-9-]+(\.[a-zа-яё0-9-]+)+$/;

/** «https://www.site.org/page» → «www.site.org»; no name of a site — null. */
export function siteOf(typed: string): string | null {
  const name = typed
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/?#:].*$/, "")
    .replace(/\.$/, "");
  return NAME.test(name) ? name : null;
}

const BASE = 36;
const MAX = 26;

/** One coded label without its «xn--»; null when it is not one. */
function decoded(label: string): string | null {
  const cut = label.lastIndexOf("-");
  const out = Array.from(cut > 0 ? label.slice(0, cut) : "", (c) => c.codePointAt(0) as number);
  let at = cut > 0 ? cut + 1 : 0;
  let n = 128;
  let i = 0;
  let bias = 72;
  while (at < label.length) {
    const before = i;
    let weight = 1;
    for (let k = BASE; ; k += BASE) {
      const c = label.charCodeAt(at++);
      // a…z are 0…25, 0…9 are 26…35; past the end the code is NaN
      const digit = c >= 97 && c <= 122 ? c - 97 : c >= 48 && c <= 57 ? c - 22 : -1;
      if (digit < 0) return null;
      i += digit * weight;
      const least = Math.min(Math.max(k - bias, 1), MAX);
      if (digit < least) break;
      weight *= BASE - least;
    }
    const size = out.length + 1;
    let delta = Math.floor((i - before) / (before ? 2 : 700));
    delta += Math.floor(delta / size);
    let k = 0;
    for (; delta > ((BASE - 1) * MAX) / 2; k += BASE) delta = Math.floor(delta / (BASE - 1));
    bias = k + Math.floor((BASE * delta) / (delta + 38));
    n += Math.floor(i / size);
    i %= size;
    if (n > 0x10ffff) return null;
    out.splice(i++, 0, n);
  }
  return String.fromCodePoint(...out);
}

/** «xn--e1afmkfd.xn--p1ai» → «пример.рф». */
export const siteText = (host: string) =>
  host
    .split(".")
    .map((label) => (label.startsWith("xn--") ? (decoded(label.slice(4)) ?? label) : label))
    .join(".");
