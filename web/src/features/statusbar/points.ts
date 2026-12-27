// One point at a time (spec «Доступ», «Строка состояния»; the order is the table of shared decisions, section 9): every
// part puts its point here with its number, and the status bar shows only the one with the smallest number. A point
// leaves when its part takes it back (seen, answered, gone). The numbers: 2 — «Вас приняли», 3 — «Заявки»,
// 5 — «Новый участник»; net-6: 4 — «Новый id», 6 — «Сохраните личный ключ».
import { useSyncExternalStore } from "react";

export type Point = {
  /** The row of the shared table: the smaller, the sooner. */
  order: number;
  /** One point per id: a new one with the same id replaces it. */
  id: string;
  label: string;
  onPress: () => void;
  /** A second, quiet button beside the point («Потом» of «Сохраните личный ключ», net-6). */
  aside?: { label: string; onPress: () => void };
};

let points: Point[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function putPoint(point: Point) {
  const same = points.find((p) => p.id === point.id);
  if (same && same.order === point.order && same.label === point.label && same.onPress === point.onPress)
    return;
  points = [...points.filter((p) => p.id !== point.id), point];
  emit();
}

export function takePoint(id: string) {
  if (!points.some((p) => p.id === id)) return;
  points = points.filter((p) => p.id !== id);
  emit();
}

/** The point shown now: the smallest order, then the earliest put. */
export function currentPoint(): Point | null {
  let best: Point | null = null;
  for (const p of points) if (!best || p.order < best.order) best = p;
  return best;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePoint(): Point | null {
  return useSyncExternalStore(subscribe, currentPoint, currentPoint);
}

/** For tests: no points. */
export function clearPoints() {
  points = [];
  emit();
}
