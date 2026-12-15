// Слой оболочки: рамка и все открытые панели — одна фигура SVG поверх окна содержимого.
// Порядок слоёв: фон окна содержимого → содержимое окна (ShellWindow) → фигура (рамка и панели, непрозрачная, с
// вырезом окна) → то, что лежит на рамке, и содержимое панелей. Фигура сама скругляет и обрезает окно содержимого.
// Шаг 1 — только страница-образец; приложение переводится на оболочку в шаге 2.

import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { NARROW_BELOW, ShellEngine } from "./engine";
import type { Frame } from "./geometry";
import "../../styles/amorph.css";
import "./amorph.css";

/** Части рамки в точках CSS: верхняя полоса, правая кромка, строка состояния, колонка. */
export interface FrameParts {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const DESKTOP_FRAME: FrameParts = { top: 56, right: 10, bottom: 32, left: 64 };
export const NARROW_FRAME: FrameParts = { top: 56, right: 0, bottom: 32, left: 0 };
const WINDOW_RADIUS = 24;
const JOIN_RADIUS = 20;

interface ShellContext {
  engine: ShellEngine;
  narrow: boolean;
}

const Ctx = createContext<ShellContext | null>(null);

export function useShell(): ShellContext {
  const c = useContext(Ctx);
  if (!c) throw new Error("ShellPanel и ShellWindow живут только внутри ShellLayer");
  return c;
}

/** Настройка «уменьшить движение» с подпиской на её смену. */
export function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

export function ShellLayer({
  frame = DESKTOP_FRAME,
  narrowFrame = NARROW_FRAME,
  narrowBelow = NARROW_BELOW,
  engine: given,
  className,
  children,
}: {
  frame?: FrameParts;
  narrowFrame?: FrameParts;
  narrowBelow?: number;
  /** Свой двигатель (тесты, страница-образец со счётчиками); по умолчанию — новый. */
  engine?: ShellEngine;
  className?: string;
  children?: ReactNode;
}) {
  const [engine] = useState(() => given ?? new ShellEngine());
  const root = useRef<HTMLDivElement>(null);
  const path = useRef<SVGPathElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const narrow = size != null && size.width < narrowBelow;
  const parts = narrow ? narrowFrame : frame;

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((s) =>
        s && s.width === r.width && s.height === r.height ? s : { width: r.width, height: r.height },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    engine.onPath = (d) => path.current?.setAttribute("d", d);
    return () => {
      engine.onPath = () => {};
    };
  }, [engine]);

  useLayoutEffect(() => {
    if (!size) return;
    const f: Frame = { ...size, ...parts, windowRadius: WINDOW_RADIUS, joinRadius: JOIN_RADIUS };
    engine.setFrame(f, narrow);
  }, [engine, size, parts, narrow]);

  useEffect(() => () => engine.dispose(), [engine]);

  const vars = {
    "--am-frame-top": `${parts.top}px`,
    "--am-frame-right": `${parts.right}px`,
    "--am-frame-bottom": `${parts.bottom}px`,
    "--am-frame-left": `${parts.left}px`,
  } as CSSProperties;

  return (
    <Ctx.Provider value={{ engine, narrow }}>
      <div
        ref={root}
        className={className ? `am-shell ${className}` : "am-shell"}
        style={vars}
        data-narrow={narrow || undefined}
        data-ready={size ? "" : undefined}
      >
        {children}
        <svg
          className="am-shell__shape"
          aria-hidden="true"
          focusable="false"
          width={size?.width ?? 0}
          height={size?.height ?? 0}
          viewBox={`0 0 ${size?.width ?? 0} ${size?.height ?? 0}`}
        >
          <path ref={path} fillRule="evenodd" />
        </svg>
      </div>
    </Ctx.Provider>
  );
}

/** Окно содержимого: обычная вёрстка в вырезе рамки; углы скругляет фигура поверх. */
export function ShellWindow({
  children,
  className,
  ...rest
}: {
  children?: ReactNode;
  className?: string;
  id?: string;
}) {
  useShell();
  return (
    <div className={className ? `am-shell__window ${className}` : "am-shell__window"} {...rest}>
      {children}
    </div>
  );
}
