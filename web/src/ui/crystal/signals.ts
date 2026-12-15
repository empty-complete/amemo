// Сигналы для кристалла, которых нет в данных службы: диктовка и громкость, поток ответа, ожидание человека.
// Их выставляют диктовка и чат одной строкой (`crystalSignals.set({ dictating: true })`), не зная о кристалле больше.
import { useSyncExternalStore } from "react";

export type CrystalSignals = {
  dictating: boolean;
  /** Громкость голоса 0…1 из потока микрофона диктовки. */
  level: number;
  streaming: boolean;
  attention: boolean;
  /** Когда закончился ответ или запомнилась запись (мс). */
  doneAt: number | null;
};

let value: CrystalSignals = { dictating: false, level: 0, streaming: false, attention: false, doneAt: null };
const subs = new Set<() => void>();

export const crystalSignals = {
  get: () => value,
  set(patch: Partial<CrystalSignals>) {
    const next = { ...value, ...patch };
    if (Object.keys(patch).every((k) => next[k as keyof CrystalSignals] === value[k as keyof CrystalSignals]))
      return;
    value = next;
    for (const f of subs) f();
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
    value = { dictating: false, level: 0, streaming: false, attention: false, doneAt: null };
    for (const f of subs) f();
  },
};

export const useCrystalSignals = () =>
  useSyncExternalStore(crystalSignals.subscribe, crystalSignals.get, crystalSignals.get);
