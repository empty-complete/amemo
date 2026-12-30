// The records around one (FINAL 5.3): which of them, where they stand, and which of them are linked with each other.
// Pure: the page has the links already, the graph of the service gives the rest.
import type { components } from "../../api/schema";
import { type Line, mentionRows, sorted } from "./grouping";

type S = components["schemas"];
export type Neighbour = { ref: string; label: string };
export type Spot = { x: number; y: number };

/** So many stand around: more names would lie over each other. */
const MOST = 8;

/** One record has two addresses (atm:, ent:). */
export const idOf = (ref: string) => ref.replace(/^(atm|ent):/, "");

/** The thing it belongs to first, then one record of every line of links in turn. first, stands: the newest records that
 * name this one, and those that have their place already (useGroups.ts). */
export function neighboursOf(
  thing: S["RefLabel"] | undefined,
  lines: readonly Line[],
  first: readonly S["RecordSummary"][],
  stands: ReadonlySet<string>,
  lang: string,
): Neighbour[] {
  const out = new Map<string, Neighbour>();
  const add = ({ ref, label }: Neighbour) => {
    if (out.size < MOST && !out.has(idOf(ref))) out.set(idOf(ref), { ref, label });
  };
  if (thing) add(thing);
  const all = lines.map((line) => {
    const named = first.filter((r) => line.asks.includes(r.kind_or_class));
    return sorted([...line.rows, ...mentionRows(named, stands)], line.parts, lang);
  });
  for (let i = 0; out.size < MOST && all.some((rows) => rows[i]); i++)
    for (const rows of all) {
      const row = rows[i];
      if (row) add(row);
    }
  return [...out.values()];
}

/** The middle, and how far from it the others stand, in hundredths of the place. */
export const MIDDLE: Spot = { x: 50, y: 48 };
const FAR = { x: 33, y: 38 };

/** The first one stands at the top, the next ones go round. Seven stand as eight do, without the lowest: of an odd
 * number the two lowest names would lie over each other. */
export function spotsOf(count: number): Spot[] {
  const places = count === 7 ? 8 : count;
  const spots = Array.from({ length: places }, (_, i) => {
    const angle = (i / places) * 2 * Math.PI - Math.PI / 2;
    return { x: MIDDLE.x + FAR.x * Math.cos(angle), y: MIDDLE.y + FAR.y * Math.sin(angle) };
  });
  return count === places ? spots : spots.filter((_, i) => i !== places / 2);
}

/** Over so much of the height the name stands above its point, else under it. */
export const above = ({ y }: Spot) => y < 30;

/** Neighbours that are linked with each other, each pair once. */
export function pairsOf(refs: readonly string[], edges: readonly { src: string; dst: string }[]) {
  const at = new Map(refs.map((ref, i) => [idOf(ref), i]));
  const pairs = new Map<string, [number, number]>();
  for (const { src, dst } of edges) {
    const [a, b] = [at.get(idOf(src)), at.get(idOf(dst))].sort((x, y) => (x ?? 0) - (y ?? 0));
    if (a !== undefined && b !== undefined && a !== b) pairs.set(`${a} ${b}`, [a, b]);
  }
  return [...pairs.values()];
}
