// Панель оболочки: выступ рамки, который растёт от своего края. Форму рисует слой оболочки (одна фигура с рамкой);
// здесь — обычная область страницы с ролью и названием, поставленная на место полностью открытой панели и
// обрезанная по текущей форме (clip-path). Вёрстка содержимого во время роста не меняется — меняется только обрезка,
// поэтому текст не переносится заново на каждом кадре, а прокрутка и фокус работают как в любой области; само
// содержимое сдвигается (transform) к текущему углу панели, чтобы въезжать вместе с её краем.
// Фокус: при открытии уходит в панель, при закрытии возвращается туда, откуда её открыли; Esc закрывает.

import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { useReducedMotion } from "../motion/effects";
import type { PanelFrame, PanelSpec } from "./engine";
import type { Edge } from "./geometry";
import { useShell } from "./Shell";

export interface ShellPanelProps {
  open: boolean;
  onClose?: () => void;
  edge: Edge;
  /** Начало вдоль края от начала стороны окна содержимого. */
  offset: number;
  /** Длина вдоль края; "full" — вся сторона. */
  length: number | "full";
  /** Глубина от края внутрь. */
  depth: number;
  radius?: number;
  align?: "start" | "center" | "end";
  grow?: "both" | "depth";
  /** Название области для программ чтения с экрана. */
  label: string;
  /** Застывший прогресс 0…1 — только для страницы-образца и снимков. */
  progress?: number;
  className?: string;
  children?: ReactNode;
}

const FOCUSABLE = "[data-autofocus], [autofocus]";

export function ShellPanel({
  open,
  onClose,
  edge,
  offset,
  length,
  depth,
  radius = 24,
  align,
  grow,
  label,
  progress,
  className,
  children,
}: ShellPanelProps) {
  const { engine } = useShell();
  const id = useId();
  const reduced = useReducedMotion();
  const el = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const shown = open || progress != null;
  // содержимое живёт, пока панель открыта или ещё закрывается
  const [mounted, setMounted] = useState(shown);
  if (shown && !mounted) setMounted(true);
  // откуда открыли: запоминается при переходе в «открыта» ещё до отрисовки, пока фокус на открывателе
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && progress == null) {
    const active = typeof document === "undefined" ? null : document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }
  wasOpen.current = open;

  const spec: PanelSpec = {
    edge,
    offset,
    length: length === "full" ? Number.MAX_SAFE_INTEGER : length,
    depth,
    radius,
    align,
    grow: length === "full" ? "depth" : grow,
  };
  const specKey = JSON.stringify(spec);
  const specRef = useRef(spec);
  specRef.current = spec;

  // регистрация: кадры двигателя пишут положение, обрезку и прозрачность прямо в стиль
  useLayoutEffect(() => {
    const apply = (f: PanelFrame) => {
      const node = el.current;
      if (!node) return;
      const s = node.style;
      if (f.full) {
        s.left = `${f.full.x}px`;
        s.top = `${f.full.y}px`;
        s.width = `${f.full.width}px`;
        s.height = `${f.full.height}px`;
      }
      s.clipPath = f.clip;
      const body = node.firstElementChild;
      if (body instanceof HTMLElement) {
        body.style.opacity = String(Math.round(f.opacity * 1000) / 1000);
        // содержимое прижато к текущему верхнему левому углу панели и въезжает вместе с её свободным краем
        body.style.transform = f.shift.x || f.shift.y ? `translate(${f.shift.x}px, ${f.shift.y}px)` : "";
      }
      s.visibility = f.progress > 0 || f.moving ? "visible" : "hidden";
    };
    return engine.register(id, specRef.current, apply, () => setMounted(false));
  }, [engine, id]);

  useLayoutEffect(() => {
    engine.update(id, JSON.parse(specKey) as PanelSpec);
  }, [engine, id, specKey]);

  useLayoutEffect(() => {
    engine.set(id, shown, { reduced, fixed: progress ?? null });
  }, [engine, id, shown, reduced, progress]);

  // фокус: при открытии — в панель; при закрытии — обратно к открывателю, если фокус был в панели. Возврат — в теле
  // эффекта, а не в его очистке: очистка идёт посреди фиксации React, и React после неё возвращает фокус туда, где
  // он был до фиксации (внутрь закрывающейся панели).
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (progress != null) return;
    if (!open) {
      const back = opener.current;
      if (restore.current && back?.isConnected) back.focus({ preventScroll: true });
      restore.current = false;
      return;
    }
    const node = el.current;
    if (!node) return;
    const target = node.querySelector<HTMLElement>(FOCUSABLE) ?? node;
    target.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      restore.current = !active || active === document.body || node.contains(active);
    };
  }, [open, progress]);

  if (!mounted) return null;
  const closing = !open && progress == null;
  return (
    <section
      ref={el}
      aria-label={label}
      tabIndex={-1}
      // до первого кадра двигателя панели не видно; дальше видимость ведёт двигатель
      style={{ visibility: "hidden" }}
      className={className ? `am-panel ${className}` : "am-panel"}
      data-edge={edge}
      inert={closing || undefined}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || !onClose) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="am-panel__body">{children}</div>
    </section>
  );
}
