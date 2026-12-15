// Облик состояний — одна таблица на оба вида (план, §3): упрощённый получает её как переменные CSS, полный — как
// uniform-ы шейдера. Поэтому малый и большой кристалл в одном состоянии ведут себя одинаково.
import type { CrystalState } from "./state";

export type Tone = "light" | "warm" | "fault" | "dim";

export type Look = {
  /** Яркость внутреннего света, 0…1. */
  glow: number;
  /** Цвет света: основной, тёплый («нужен человек»), приглушённо-красный (ошибка), серый (сон). */
  tone: Tone;
  /** Вращение вокруг вертикали, оборотов в секунду (в упрощённом виде — полоса света по граням). */
  spin: number;
  /** Постоянный наклон, градусы (по часовой — вправо). */
  tilt: number;
  /** Покачивание, амплитуда в градусах. */
  sway: number;
  /** Парение: множитель амплитуды (1 — обычное, 0 — нет). */
  float: number;
  /** Опускание, доля размера рамки. */
  drop: number;
  /** Свет внутри закручивается. */
  swirl: boolean;
  /** Биение света, период в секундах; 0 — нет. */
  beat: number;
  /** Одна вспышка при входе в состояние. */
  flash: boolean;
};

const base: Look = {
  glow: 0.72,
  tone: "light",
  spin: 0.05,
  tilt: 0,
  sway: 0,
  float: 1,
  drop: 0,
  swirl: false,
  beat: 0,
  flash: false,
};

export const LOOKS: Record<CrystalState, Look> = {
  idle: base,
  // наклон к полю ввода (оно ниже и левее панели), свет — по громкости
  listening: { ...base, glow: 0.8, spin: 0.03, tilt: -7 },
  thinking: { ...base, glow: 0.86, spin: 0.15, swirl: true },
  // период 0,9 с — около 1,1 Гц, ниже порога мигания в 3 Гц
  answering: { ...base, glow: 0.84, spin: 0.07, beat: 0.9 },
  done: { ...base, glow: 0.9, flash: true },
  attention: { ...base, glow: 0.8, tone: "warm", spin: 0.03, sway: 3 },
  error: { ...base, glow: 0.32, tone: "fault", spin: 0, tilt: 11, float: 0.4 },
  sleeping: { ...base, glow: 0.14, tone: "dim", spin: 0, float: 0, drop: 0.06 },
};

/** Период вспышки «готово», с: одна вспышка, ни при каком ритме не чаще 3 раз в секунду. */
export const FLASH_S = 0.7;
/** Период парения, с. */
export const FLOAT_S = 4;

/** Амплитуда парения в px по размеру рамки: в строке состояния кристалл не прыгает рядом с текстом. */
export function floatPx(size: number) {
  return size < 24 ? 0 : size < 64 ? 1 : size < 128 ? 2 : 3;
}

/** Плоский значок, объёмный упрощённый или место под полный вид. */
export type Tier = "flat" | "faceted" | "large";
export const tierOf = (size: number): Tier => (size < 24 ? "flat" : size < 64 ? "faceted" : "large");
