// Полный стеклянный вид (ленивый кусок): занимает общий холст, передаёт шейдеру облик состояния и цвета темы,
// поворачивается к указателю. Любой сбой — `onFail`, и обёртка показывает упрощённый вид того же размера.
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LOOKS } from "../look";
import type { CrystalState } from "../state";
import { cssColor } from "./colors";
import { acquire, type FrameStats, type Glass } from "./renderer";

const MAX_TURN = (10 * Math.PI) / 180;
/** Состояния, в которых кристалл в работе: полная частота кадров. Покой — 30, сон и ошибка — по изменению. */
const ACTIVE = new Set<CrystalState>(["listening", "thinking", "answering", "done", "attention"]);

declare global {
  interface Window {
    __crystalStats?: FrameStats;
  }
}

function useDarkTheme() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === "dark");
  useEffect(() => {
    const mo = new MutationObserver(() => setDark(document.documentElement.dataset.theme === "dark"));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

export default function CrystalGlass({
  state,
  size,
  level = 0,
  still,
  fallback,
  onFail,
}: {
  state: CrystalState;
  size: number;
  level?: number;
  still: number | null;
  fallback: ReactNode;
  onFail: () => void;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const glass = useRef<Glass | null>(null);
  const [busy, setBusy] = useState(false);
  const dark = useDarkTheme();
  const fail = useRef(onFail);
  fail.current = onFail;

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = new URLSearchParams(window.location.search).has("measure")
      ? (s: FrameStats) => {
          window.__crystalStats = s;
        }
      : undefined;
    try {
      const g = acquire(el, size, () => fail.current(), measure);
      if (!g) {
        setBusy(true);
        return;
      }
      glass.current = g;
      return () => {
        g.release();
        glass.current = null;
      };
    } catch (e) {
      console.warn(e);
      fail.current();
    }
  }, [size]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: новый размер — новый холст, ему нужен облик заново
  useEffect(() => {
    const g = glass.current;
    const root = host.current?.closest(".cr");
    if (!g || !root) return;
    try {
      const look = LOOKS[state];
      const listening = state === "listening" ? 0.6 + 0.4 * Math.max(0, Math.min(1, level)) : 1;
      g.set({
        glow: look.glow * listening,
        spin: look.spin,
        swirl: look.swirl ? 1 : 0,
        tone: cssColor(root, "var(--cr-tone)", [90, 140, 230]),
        glass: cssColor(root, "var(--cr-glass)", [60, 70, 100]),
        bg: cssColor(root, "var(--background)", dark ? [27, 27, 26] : [250, 249, 246]),
        rim: cssColor(root, "var(--cr-rim)", dark ? [255, 255, 255] : [40, 45, 70]),
        dark,
        fps: ACTIVE.has(state) ? 60 : state === "idle" ? 30 : 0,
        flash: look.flash,
      });
      if (still != null) g.still(still);
    } catch (e) {
      console.warn(e);
      fail.current();
    }
  }, [state, level, dark, still, size]);

  // лёгкий поворот к указателю, не больше 10°
  useEffect(() => {
    if (still != null) return;
    const onMove = (e: PointerEvent) => {
      const g = glass.current;
      const r = host.current?.getBoundingClientRect();
      if (!g || !r) return;
      const dx = (e.clientX - (r.left + r.width / 2)) / 400;
      const dy = (e.clientY - (r.top + r.height / 2)) / 400;
      const l = Math.hypot(dx, dy);
      const k = l > 1 ? 1 / l : 1;
      // указатель справа — передняя грань поворачивается вправо; ниже — кристалл наклоняется к нему
      g.turn(-dx * k * MAX_TURN, -dy * k * MAX_TURN);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, [still]);

  return busy ? fallback : <span ref={host} className="cr__glass-host" />;
}
