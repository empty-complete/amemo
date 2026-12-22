// Облик состояний контурного Каталиста: поза и глаза (видны и в неподвижном кадре) и периоды движения. Решение
// владельца 22 декабря 2026: рисунок владельца контуром, цвет текста, только анимация; ни заливки, ни свечения,
// ни цвета по состоянию. crystal.css рисует позы по data-state и берёт периоды из переменных --cr-*.
import type { CrystalState } from "./state";

/** Глаза: открыты, смотрят вверх, опущены (к тексту ответа), довольные дуги, широко, скошены друг к другу
 * («брови»), закрыты (короткие черты). */
export type Eyes = "open" | "up" | "low" | "happy" | "wide" | "slant" | "closed";

export type Look = {
  eyes: Eyes;
  /** Постоянный наклон всего рисунка, градусы (по часовой — вправо). */
  tilt: number;
  /** Линии вполсилы (сон). */
  dim: boolean;
  /** Периоды движения, с; 0 — нет. */
  float: number;
  blink: number;
  glance: number;
  /** Глаза ходят из стороны в сторону («думает»). */
  scan: number;
  /** Короткая черта света бежит по рёбрам («думает»). */
  spark: number;
  nod: number;
  /** Глаза живые: лёгкое биение («отвечает»). */
  pulse: number;
  /** Медленное дыхание (сон). */
  breathe: number;
};

const still: Look = {
  eyes: "open",
  tilt: 0,
  dim: false,
  float: 0,
  blink: 0,
  glance: 0,
  scan: 0,
  spark: 0,
  nod: 0,
  pulse: 0,
  breathe: 0,
};

export const LOOKS: Record<CrystalState, Look> = {
  // медленное парение, моргание раз в 6 с, иногда взгляд в сторону
  idle: { ...still, float: 4, blink: 6, glance: 13 },
  // наклон к полю ввода (оно ниже и левее), глаза растут с громкостью голоса
  listening: { ...still, tilt: -8, blink: 6 },
  thinking: { ...still, eyes: "up", scan: 3.2, spark: 2.4, blink: 7 },
  // глаза опущены к тексту ответа; лёгкий кивок
  answering: { ...still, eyes: "low", nod: 1.2, pulse: 0.9, blink: 5 },
  // довольные глаза-дуги; один подскок (HOP_S) при входе
  done: { ...still, eyes: "happy" },
  // прямо, глаза широко и на человека, короткий кивок раз в несколько секунд
  attention: { ...still, eyes: "wide", nod: 3.5, blink: 6 },
  // накренён, глаза скошены друг к другу, парения нет
  error: { ...still, eyes: "slant", tilt: 10 },
  sleeping: { ...still, eyes: "closed", dim: true, breathe: 6 },
};

/** Длительность подскока «готово», с: одно движение, меньше времени самого состояния (1,2 с). */
export const HOP_S = 0.7;
/** Сколько длится одно моргание (закрыть и открыть), с. crystal.css берёт его долей периода (--cr-blink-h). */
export const BLINK_S = 0.24;

/** Переменные моргания для crystal.css: середина моргания и его половина в долях периода. */
export function blinkVars(period: number): { center: number; half: number } {
  if (!period) return { center: 2, half: 1 };
  const half = BLINK_S / 2 / period;
  return { center: +(1 - half).toFixed(4), half: +half.toFixed(4) };
}

/** Плоский значок (строка состояния) или полный рисунок с внутренними рёбрами. */
export type Tier = "flat" | "full";
export const tierOf = (size: number): Tier => (size < 24 ? "flat" : "full");

/** Толщина линий в единицах рисунка (поле 128) по нарисованному размеру: как в файле владельца. В строке состояния
 * — как у соседних значков (1,6 px при поле 16). */
export function strokes(size: number): { edges: number; eyes: number } {
  if (size < 24) {
    const unit = 128 / size;
    // глаза тоньше и дальше друг от друга (CrystalGlyph): при масштабе 1 они видны двумя, а не одной чертой
    return { edges: +(1.6 * unit).toFixed(2), eyes: +(1.5 * unit).toFixed(2) };
  }
  if (size <= 32) return { edges: 4, eyes: 6 };
  if (size <= 48) return { edges: 3, eyes: 5.5 };
  return { edges: 2, eyes: 4.5 };
}

/** Амплитуда парения в единицах рисунка: 1–3 px на экране. */
export function floatUnits(size: number) {
  const px = size < 24 ? 0 : size < 64 ? 1 : size < 128 ? 2 : 3;
  return +((px * 128) / size).toFixed(2);
}
