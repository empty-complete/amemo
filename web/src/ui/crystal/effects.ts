// Условия, которые кристалл проверяет перед движением: уровень эффектов, видимость окна, WebGL2, неподвижный кадр.
import { createContext, useContext, useSyncExternalStore } from "react";
import { useEffectsLevel } from "../motion/effects";

export type CrystalMotion = "all" | "calm" | "off";

const reduceQuery = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;

function subscribeReduce(f: () => void) {
  const mq = reduceQuery();
  mq?.addEventListener?.("change", f);
  return () => mq?.removeEventListener?.("change", f);
}

/**
 * Уровень эффектов для кристалла.
 * ХУК(Эффекты): настройки «Эффекты» (все / спокойные / выключены) на main ещё нет — она приходит с feat/motion
 * (`useEffectsLevel` в ui/motion/effects.ts). Когда она в main, здесь одна строка: `return useEffectsLevel();`.
 * До тех пор системное «уменьшить движение» выбирает «спокойные», как велит спецификация.
 */
export function useCrystalMotion(): CrystalMotion {
  const env = useContext(CrystalEnv);
  // настройка «Эффекты» (feat/motion в main); без выбора «уменьшить движение» в системе выбирает «спокойные»
  const level = useEffectsLevel();
  return env.motion ?? level;
}

/** Окно показано; скрытое — отрисовка остановлена, холст отпущен. */
export function useWindowVisible(): boolean {
  return useSyncExternalStore(
    (f) => {
      document.addEventListener("visibilitychange", f);
      return () => document.removeEventListener("visibilitychange", f);
    },
    () => document.visibilityState !== "hidden",
    () => true,
  );
}

let gl2: boolean | null = null;
/** WebGL2 есть и даёт контекст. Проверяется один раз; тест может сбросить. */
export function hasWebGL2(): boolean {
  if (gl2 !== null) return gl2;
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("webgl2");
    gl2 = !!ctx;
    ctx?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    gl2 = false;
  }
  return gl2;
}
export function resetWebGL2Probe(value: boolean | null = null) {
  gl2 = value;
}

/** Ключ хранилища снимков (тот же, что у эффектов feat/motion): число — секунды неподвижного кадра. */
const STILL_KEY = "amemo.effects.still";

/** Окружение кристаллов: демо-страница задаёт неподвижный кадр и уровень эффектов для всех кристаллов внутри. */
export const CrystalEnv = createContext<{
  still?: number | null;
  motion?: CrystalMotion;
  /** false — без полного вида (сетка демо: много больших кристаллов рядом). */
  glass?: boolean;
}>({});

export const useCrystalGlassAllowed = () => useContext(CrystalEnv).glass !== false;

/** Время неподвижного кадра в секундах или null, если кристалл живой. */
export function useCrystalStill(): number | null {
  const env = useContext(CrystalEnv);
  if (env.still != null) return env.still;
  try {
    const v = window.localStorage.getItem(STILL_KEY);
    if (v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : 1;
  } catch {
    return null;
  }
}
