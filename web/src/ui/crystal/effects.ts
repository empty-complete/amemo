// Условия, которые Каталист проверяет перед движением: уровень эффектов, «уменьшить движение», видимость окна,
// неподвижный кадр для снимков.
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
 * Уровень движения Каталиста: «Эффекты» (все / спокойные / выключены); системное «уменьшить движение» — без
 * движения вовсе. «Спокойные» — только моргание и поза.
 */
export function useCrystalMotion(): CrystalMotion {
  const env = useContext(CrystalEnv);
  const level = useEffectsLevel();
  const reduce = useSyncExternalStore(
    subscribeReduce,
    () => !!reduceQuery()?.matches,
    () => false,
  );
  if (env.motion) return env.motion;
  return reduce ? "off" : level;
}

/** Окно показано; скрытое — движение стоит. */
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

/** Ключ хранилища снимков (тот же, что у эффектов): число — секунды неподвижного кадра. */
const STILL_KEY = "amemo.effects.still";

/** Окружение: демо-страница задаёт неподвижный кадр и уровень эффектов для всех кристаллов внутри. */
export const CrystalEnv = createContext<{
  still?: number | null;
  motion?: CrystalMotion;
}>({});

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
