// Сигналы для кристалла, которых нет в данных службы: диктовка и громкость, поток ответа, ожидание человека.
// Их выставляют диктовка и чат одной строкой (`crystalSignals.set({ dictating: true })`), не зная о кристалле больше.
import { useEffect, useSyncExternalStore } from "react";
import type { Dot } from "./look";

export type CrystalSignals = {
  dictating: boolean;
  /** Громкость голоса 0…1 из потока микрофона диктовки. */
  level: number;
  streaming: boolean;
  attention: boolean;
  /** Когда закончился ответ или запомнилась запись (мс). */
  doneAt: number | null;
  /** Кружок у фигуры, один на все места, где она стоит; решает строка состояния (statusbar/Keeper.tsx). */
  dot: Dot | null;
};

const QUIET: CrystalSignals = {
  dictating: false,
  level: 0,
  streaming: false,
  attention: false,
  doneAt: null,
  dot: null,
};
let value = QUIET;
const subs = new Set<() => void>();
/** Сколько мест сейчас ждут человека (предложение ждёт подтверждения): «нужен человек», пока есть хоть одно. */
let holds = 0;
/** Растёт при сбросе: снятие ожидания, взятого до сброса, ничего не меняет. */
let generation = 0;

export const crystalSignals = {
  get: () => value,
  set(patch: Partial<CrystalSignals>) {
    const next = { ...value, ...patch };
    if (Object.keys(patch).every((k) => next[k as keyof CrystalSignals] === value[k as keyof CrystalSignals]))
      return;
    value = next;
    for (const f of subs) f();
  },
  /** Место ждёт решения человека; вернувшаяся функция снимает ожидание (повторный вызов ничего не делает). */
  hold() {
    holds += 1;
    crystalSignals.set({ attention: true });
    let released = false;
    const mine = generation;
    return () => {
      if (released || mine !== generation) return;
      released = true;
      holds -= 1;
      if (holds === 0) crystalSignals.set({ attention: false });
    };
  },
  /** Ответ закончен или запись запомнена: одна вспышка «готово». */
  done() {
    crystalSignals.set({ doneAt: Date.now() });
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  },
  reset() {
    holds = 0;
    generation += 1;
    value = QUIET;
    for (const f of subs) f();
  },
};

export const useCrystalSignals = () =>
  useSyncExternalStore(crystalSignals.subscribe, crystalSignals.get, crystalSignals.get);

/** Только кружок: громкость голоса меняется каждый кадр и такому месту не нужна. */
export const useCrystalDot = () =>
  useSyncExternalStore(
    crystalSignals.subscribe,
    () => value.dot,
    () => value.dot,
  );

/** Пока `waiting`, кристалл говорит «нужен человек»: предложение или выбор ждёт этого человека. */
export function useCrystalAttention(waiting: boolean) {
  useEffect(() => (waiting ? crystalSignals.hold() : undefined), [waiting]);
}
