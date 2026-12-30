import { type ComponentProps, type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { fadeBehind } from "../../ui/motion/slide";
import { useClearOfWindow } from "./clearOfWindow";
import { dismissFailure, type Pending, standWhile, undo, useFailures, usePending } from "./submitQueue";
import "./write.css";

/** Строка уходит за 150 мс там, где стояла; сама она снята сразу, и нажать её уже нельзя. */
export function Toast(props: ComponentProps<"div">) {
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = line.current;
    return () => {
      if (el) fadeBehind(el, 150);
    };
  }, []);
  return <div ref={line} {...props} />;
}

/** «Записано: вопрос · Отменить» — одна строка на пакет, пока идёт окно отмены; не вышло — строка с причиной, без связи
 * с кнопкой «Повторить». Строки лежат над окнами: data-react-aria-top-layer говорит React Aria, что они не часть
 * страницы под окном, — их читают, нажимают и доходят до них клавишей Tab, а окно от этого не закрывается. */
export function UndoToasts({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  const pending = usePending();
  const failures = useFailures();
  // время строк стоит, пока на них указатель или фокус; под указателем, который просто лежал здесь, оно идёт
  const stack = useRef<HTMLDivElement>(null);
  useClearOfWindow(stack);
  useEffect(() => {
    const lines = stack.current;
    if (!lines) return;
    let reached = false;
    const move = () => {
      reached = true;
    };
    lines.addEventListener("pointermove", move);
    const free = standWhile(() => {
      reached = reached && lines.matches(":hover");
      return reached || lines.contains(document.activeElement);
    });
    return () => {
      lines.removeEventListener("pointermove", move);
      free();
    };
  }, []);
  const button = useRef<HTMLButtonElement>(null);
  const latest = pending.at(-1);
  const next = latest?.apply && !latest.brief ? latest.id : undefined;
  useEffect(() => {
    if (!next) return;
    let from: HTMLElement | null = null;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented || !button.current) return;
      const active = document.activeElement;
      if (active?.closest('[role="menu"], [role="listbox"]')) return;
      // a window keeps Tab for itself, so there it is caught on its way down; who fills in fields goes on to the next
      const inside = !!active?.closest('[role="dialog"], [role="alertdialog"]');
      if (inside !== (e.eventPhase === Event.CAPTURING_PHASE)) return;
      if (inside && active?.matches("input, textarea, [contenteditable]")) return;
      if (active === button.current) {
        // Resume the normal Tab order where the person left it.
        from?.focus({ preventScroll: true });
        free();
      } else if (!e.shiftKey && active instanceof HTMLElement) {
        e.preventDefault();
        from = active;
        button.current.focus();
      }
    };
    const free = () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("keydown", key, true);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("keydown", key, true);
    return free;
  }, [next]);
  const line = (p: Pending) => (
    <Toast key={p.id} className="undo">
      <span>{p.toast ?? t("write.saved", { what: p.what })}</span>
      {!p.brief && (
        <button type="button" ref={next === p.id ? button : undefined} onClick={() => undo(p.id)}>
          {p.button ?? t("write.undo")}
        </button>
      )}
    </Toast>
  );
  return (
    <div className="undo-stack" data-react-aria-top-layer="true" role="status" aria-live="polite" ref={stack}>
      {children}
      {failures.map(({ id, text, go, calm, stays }) => (
        <Toast key={id} className={calm ? "undo" : "undo undo-failed"} role={calm ? undefined : "alert"}>
          <span>{text}</span>
          <button
            type="button"
            onClick={() => {
              dismissFailure(id);
              go?.press();
            }}
          >
            {go?.word ?? t("write.close")}
          </button>
          {stays && (
            <button type="button" aria-label={t("write.close")} onClick={() => dismissFailure(id)}>
              <Icon name="cross" />
            </button>
          )}
        </Toast>
      ))}
      {pending.filter((p) => !p.talk).map(line)}
      {/* they stand over the field of the talk, and here once its panel is folded (write.css) */}
      <div className="undo-stack__talk">{pending.filter((p) => p.talk).map(line)}</div>
    </div>
  );
}
