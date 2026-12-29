// Облик состояний контурного Каталиста: глаза, поворот граней и наклон. Решение владельца 22 декабря 2026:
// рисунок владельца контуром, цвет текста, только анимация; ни заливки, ни свечения. Контур и глаза стоят на
// месте, у глаз меняется только форма. crystal.css рисует позы по data-state и data-eyes, поворот — turn.ts,
// моргание — blink.ts.
import type { CrystalState } from "./state";

/** Глаза: открыты, прикрыты, растут с голосом, довольные дуги, широко, скошены друг к другу («брови»),
 * закрыты (короткие черты). */
export type Eyes = "open" | "half" | "voice" | "happy" | "wide" | "slant" | "closed";

export type Look = {
  eyes: Eyes;
  /** Градусы в секунду, пока состояние длится; 0 — кристалл стоит. */
  turn: number;
  /** Моргает: не в те мгновения, когда глаза сами говорят, что случилось. */
  blinks: boolean;
};

export const LOOKS: Record<CrystalState, Look> = {
  // парит, моргает, постояв 6–10 секунд, поворачивается на пол-оборота
  idle: { eyes: "open", turn: 0, blinks: true },
  listening: { eyes: "voice", turn: 0, blinks: true },
  // парит, как в покое, и поворачивается
  thinking: { eyes: "half", turn: 90, blinks: true },
  answering: { eyes: "open", turn: 30, blinks: true },
  // один подскок при входе
  done: { eyes: "happy", turn: 0, blinks: false },
  attention: { eyes: "wide", turn: 0, blinks: true },
  // вся фигура накренена
  error: { eyes: "slant", turn: 0, blinks: false },
  sleeping: { eyes: "closed", turn: 0, blinks: false },
};

/** Кружок у фигуры: new — есть новое (синий), needs — нужен человек, сбой или кончается лимит (жёлтый), seen —
 * уже увидено, но ещё ждёт (тонкое кольцо). */
export type Dot = "new" | "needs" | "seen";

/** Маленький знак (меньше 24 px) — внешний контур и глаза, рёбра видны, пока он поворачивается; или полный
 * рисунок. */
export type Tier = "flat" | "full";
export const tierOf = (size: number): Tier => (size < 24 ? "flat" : "full");

/** Толщина линий в единицах рисунка (поле 128) по нарисованному размеру: как в файле владельца. У маленького
 * знака — 1,5 px, как у соседних значков, а рёбра внутри тоньше, 1 px. */
export function strokes(size: number): { edges: number; inner: number; eyes: number } {
  const unit = 128 / size;
  if (size < 24) return { edges: 1.5 * unit, inner: unit, eyes: 1.5 * unit };
  if (size <= 32) return { edges: 4, inner: 4, eyes: 6 };
  if (size <= 48) return { edges: 3, inner: 3, eyes: 5.5 };
  return { edges: 2, inner: 2, eyes: 4.5 };
}

/** На сколько px он поднимается, паря: 1 px виден только у маленького знака. */
export const floatPx = (size: number) => (size < 24 ? 1 : size < 128 ? 2 : 3);
export const dotPx = (size: number) => (size <= 32 ? 8 : size <= 40 ? 10 : size < 128 ? 12 : 14);
