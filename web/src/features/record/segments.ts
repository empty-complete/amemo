/** Fragments of a record text for a split. The service indexes the text by Unicode code points (Python str), so
 * every offset here is a code-point offset, not a UTF-16 one: an emoji before a fragment must not shift it. */
export type Segment = { start: number; end: number; quote: string };
export type Part = { start: number; end: number; quote: string; segments: number[] };

/** Sentences and lines of the text, without the surrounding whitespace. */
export function segments(text: string): Segment[] {
  const cps = Array.from(text);
  const out: Segment[] = [];
  let start = 0;
  const push = (end: number) => {
    let s = start;
    let e = end;
    while (s < e && /\s/u.test(cps[s] ?? "")) s++;
    while (e > s && /\s/u.test(cps[e - 1] ?? "")) e--;
    if (e > s) out.push({ start: s, end: e, quote: cps.slice(s, e).join("") });
    start = end;
  };
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i] ?? "";
    if (c === "\n") push(i + 1);
    else if (/[.!?…]/u.test(c) && /\s/u.test(cps[i + 1] ?? " ") && !/[.!?…]/u.test(cps[i + 1] ?? ""))
      push(i + 1);
  }
  push(cps.length);
  return out;
}

/** Parts made from consecutive segments: cuts[i] — a cut after segment i; skipped parts are left out. */
export function parts(
  text: string,
  segs: Segment[],
  cuts: Set<number>,
  skipped: Set<number> = new Set(),
): Part[] {
  const cps = Array.from(text);
  const groups: number[][] = [];
  segs.forEach((_, i) => {
    if (i === 0 || cuts.has(i - 1)) groups.push([i]);
    else groups[groups.length - 1]?.push(i);
  });
  return groups
    .map((g) => {
      const first = segs[g[0] ?? 0] as Segment;
      const last = segs[g[g.length - 1] ?? 0] as Segment;
      return {
        start: first.start,
        end: last.end,
        quote: cps.slice(first.start, last.end).join(""),
        segments: g,
      };
    })
    .filter((_, i) => !skipped.has(i));
}

/** A request id that stays the same for the same intended change and changes with it (retry-safe). */
export function requestKey(prefix: string, payload: unknown, salt: string): string {
  const s = JSON.stringify(payload) + salt;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619);
    h2 = Math.imul(h2 ^ s.charCodeAt(i), 2246822519);
  }
  return `${prefix}:${salt.slice(0, 8)}:${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}
