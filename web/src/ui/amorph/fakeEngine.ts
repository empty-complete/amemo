// Двигатель оболочки с ручными часами и очередью кадров — только для тестов.
import { ShellEngine } from "./engine";

/** Двигатель с ручными часами и очередью кадров. */
export function fakeEngine() {
  let now = 0;
  const queue = new Map<number, () => void>();
  let next = 1;
  const engine = new ShellEngine({
    now: () => now,
    raf: (cb) => {
      queue.set(next, cb);
      return next++;
    },
    cancelRaf: (id) => queue.delete(id),
  });
  return {
    engine,
    pending: () => queue.size,
    /** Продвинуть время и выполнить запрошенные кадры. */
    advance(ms: number) {
      now += ms;
      const cbs = [...queue.values()];
      queue.clear();
      for (const cb of cbs) cb();
    },
  };
}
