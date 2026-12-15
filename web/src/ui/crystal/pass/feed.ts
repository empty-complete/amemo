// Поток плашек обхода из настоящих снимков хода (GET /maintenance/progress): новое между двумя опросами —
// прочитанные записи и предложения/вердикты — становится плашками. Ничего не придумывается и не повторяется по кругу.
import type { MaintenanceProgress } from "../../../api/queries";

export type Outcome =
  | "read"
  | "linked"
  | "grouped"
  | "classified"
  | "split"
  | "accepted"
  | "rejected"
  | "deferred"
  | "countered";

export type Chip = { key: string; ref: string; label: string; outcome: Outcome };

/** Не больше трёх плашек на экране; очередь — не длиннее шести, лишнее старое отбрасывается. */
export const MAX_ON_SCREEN = 3;
export const MAX_QUEUE = 6;
/** Названия длиннее 28 знаков обрезаются. */
export const MAX_LABEL = 28;

export const truncate = (s: string, n = MAX_LABEL) => {
  const chars = [...s.trim()];
  return chars.length > n ? `${chars.slice(0, n - 1).join("")}…` : chars.join("");
};

/**
 * Новые плашки снимка `p` относительно уже показанных `seen` (ключи меняются на месте).
 * Первый снимок не проигрывается целиком: из него берутся только две последние прочитанные записи и последнее
 * предложение — поток начинается сразу, но с настоящего места.
 */
export function newChips(seen: Set<string>, p: MaintenanceProgress | undefined, first: boolean): Chip[] {
  if (!p?.running || !p.run) return [];
  const run = p.run.id;
  const reads: Chip[] = p.recent.map((r) => ({
    key: `read:${run}:${r.ref}`,
    ref: r.ref,
    label: r.label || r.ref,
    outcome: "read",
  }));
  const events: Chip[] = p.events.map((e) => ({
    key: e.id,
    ref: e.ref,
    label: e.label || e.ref,
    outcome: e.outcome as Outcome,
  }));
  const fresh = (list: Chip[], keepLast: number) => {
    const out = list.filter((c) => !seen.has(c.key));
    for (const c of list) seen.add(c.key);
    return first ? out.slice(-keepLast) : out;
  };
  return [...fresh(reads, 2), ...fresh(events, 1)].slice(-MAX_QUEUE);
}
