// The change from one text to another as a change of the editor: whole lines first, then words inside the lines that
// changed. With it the text a person typed before the shared text opened goes in as their own typing (collab.ts,
// carry), over whatever the others changed meanwhile.
import { ChangeSet } from "@codemirror/state";
import { wordDiff } from "../versions/changes";

const CELLS = 4_000_000; // of the table of lines; a longer middle goes as one change

/** A line ends with \n alone, as the editor holds it. */
export const lines = (text: string) => text.replace(/\r\n?/g, "\n");
const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** The changed places as pairs of line ranges: [from, to) of the old lines, [from, to) of the new ones. */
function hunks(a: string[], b: string[]): [number, number, number, number][] {
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (!n && !m) return [];
  if (!n || !m || (n + 1) * (m + 1) > CELLS) return [[start, endA, start, endB]];
  const stride = m + 1;
  const table = new Uint32Array((n + 1) * stride);
  const at = (i: number, j: number) => table[i * stride + j] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i * stride + j] =
        a[start + i] === b[start + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out: [number, number, number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      i++;
      j++;
      continue;
    }
    const [i0, j0] = [i, j];
    while ((i < n || j < m) && !(i < n && j < m && a[start + i] === b[start + j])) {
      if (i < n && (j >= m || at(i + 1, j) >= at(i, j + 1))) i++;
      else j++;
    }
    out.push([start + i0, start + i, start + j0, start + j]);
  }
  return out;
}

/** The change that makes `to` of `from`; both with \n alone (lines). */
export function changesOf(from: string, to: string): ChangeSet {
  const a = split(from);
  const b = split(to);
  const starts = [0];
  for (const line of a) starts.push((starts[starts.length - 1] ?? 0) + line.length);
  const changes: { from: number; to: number; insert: string }[] = [];
  for (const [i0, i1, j0, j1] of hunks(a, b)) {
    let at = starts[i0] ?? from.length;
    let open: { from: number; to: number; insert: string } | null = null;
    for (const piece of wordDiff(a.slice(i0, i1).join(""), b.slice(j0, j1).join(""))) {
      if (piece.op === "same") {
        at += piece.text.length;
        open = null;
        continue;
      }
      if (!open) {
        open = { from: at, to: at, insert: "" };
        changes.push(open);
      }
      if (piece.op === "add") open.insert += piece.text;
      else {
        at += piece.text.length;
        open.to = at;
      }
    }
  }
  return ChangeSet.of(changes, from.length);
}
