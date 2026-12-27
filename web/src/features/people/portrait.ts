// Draws the portrait of a Pass Card (passField.ts) on a canvas 2D. On the card it lives: the relief rises,
// breathes and gives way under the finger, and a new id lets its colours flow in. Nothing runs while the card is
// out of sight or shows its back; under «Спокойные», «Выключены» and the system's reduced motion one finished
// picture stands.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  effectsStill,
  hasCanvas2D,
  moveMode,
  useDarkTheme,
  useEffectsLevel,
  useReducedMotion,
  useWindowVisible,
} from "../../ui/motion/effects";
import {
  type Field,
  type Frame,
  fieldOf,
  IN_LIST,
  ON_CARD,
  type Relief,
  relief,
  type Shape,
  still,
} from "./passField";

/** Milliseconds between two frames: the hills are slow, more of them would not be seen. */
const STEP = 42;
/** Seconds in which the colours of a signed card come in. */
const GROWTH = 1.9;

// one drawing board of each size for all cards: a frame is drawn in one go
const boards = new Map<Shape, Relief>();
function boardOf(shape: Shape): Relief {
  const board = boards.get(shape) ?? relief(shape);
  boards.set(shape, board);
  return board;
}

/** Puts frames on the canvas; null where there is no canvas 2D: the plastic of the card stays plain. */
function painter(canvas: HTMLCanvasElement | null, shape: Shape): ((frame: Frame) => void) | null {
  const ctx = canvas && hasCanvas2D() ? canvas.getContext("2d") : null;
  if (!ctx) return null;
  const { wide, tall, paint } = boardOf(shape);
  const image = ctx.createImageData(wide, tall);
  return (frame) => {
    paint(frame, image.data);
    ctx.putImageData(image, 0, 0);
  };
}

/** True while the element is in the window, or near it. Without an observer everything counts as seen. */
function useNear(ref: { current: Element | null }): boolean {
  const [near, setNear] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((seen) => setNear(!!seen.at(-1)?.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return near;
}

/** Effects are on in full: the card may lean, swing and live. */
export function useLively(): boolean {
  const level = useEffectsLevel();
  const reduced = useReducedMotion();
  return level === "all" && !reduced && moveMode() !== "still" && !effectsStill();
}

/** The living portrait of one card. shut: the card shows its back. */
export function usePortrait(field: Field, shut: boolean) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const finger = useRef({ x: 0, y: 0, on: false });
  // what stands on the canvas between two frames and through a pause
  const now = useRef({ time: 3, from: field, to: field, growth: 1, rise: 0, speed: 0, weight: 0 });
  const dark = useDarkTheme();
  const lively = useLively();
  const shown = useWindowVisible();
  const near = useNear(canvas);
  const runs = lively && shown && near && !shut;

  useEffect(() => {
    const put = painter(canvas.current, ON_CARD);
    if (!put) return;
    const s = now.current;
    if (!lively) {
      now.current = { ...s, from: field, to: field, growth: 1, rise: 1, speed: 0, weight: 0 };
      put(still(field, dark));
      return;
    }
    if (s.to !== field) Object.assign(s, { from: s.growth < 0.4 ? s.from : s.to, to: field, growth: 0 });
    const draw = () =>
      put({
        time: s.time,
        from: s.from,
        to: s.to,
        growth: s.growth,
        rise: s.rise,
        press: { x: finger.current.x, y: finger.current.y, weight: s.weight },
        dark,
      });
    if (!runs) {
      draw(); // the theme may have changed while nobody looks
      return;
    }
    let last = 0;
    let frame = requestAnimationFrame(function go(at) {
      frame = requestAnimationFrame(go);
      if (last && at - last < STEP) return;
      const dt = last ? Math.min(0.06, (at - last) / 1000) : STEP / 1000;
      last = at;
      // a spring with two short steps a frame, else it swings by itself
      for (let i = 0; i < 2; i++) {
        s.speed += ((1 - s.rise) * 26 - s.speed * 5.2) * (dt / 2);
        s.rise = Math.max(0, s.rise + s.speed * (dt / 2));
      }
      s.time += dt;
      s.growth = Math.min(1, s.growth + dt / GROWTH);
      s.weight += ((finger.current.on ? 1 : 0) - s.weight) * Math.min(1, dt * 7);
      draw();
    });
    return () => cancelAnimationFrame(frame);
  }, [field, dark, lively, runs]);

  /** The finger is over this place of the card, in its units; without a place it has gone. */
  const press = useCallback((x?: number, y?: number) => {
    if (x === undefined || y === undefined) finger.current.on = false;
    else finger.current = { x, y, on: true };
  }, []);
  return { canvas, press, lively };
}

/** The small portrait of a list: one picture, drawn when its row comes near and when the theme changes. */
export function useStillPortrait(id: string | null | undefined) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const dark = useDarkTheme();
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const draw = () => painter(el, IN_LIST)?.(still(fieldOf(id), dark));
    if (typeof IntersectionObserver === "undefined") {
      draw();
      return;
    }
    const io = new IntersectionObserver(
      (seen) => {
        if (!seen.some((s) => s.isIntersecting)) return;
        io.disconnect();
        draw();
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [id, dark]);
  return canvas;
}
