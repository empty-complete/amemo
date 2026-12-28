import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { dismissFailure, type Pending, standWhile, undo, useFailures, usePending } from "./submitQueue";
import "./write.css";

/** «Записано: вопрос · Отменить» — одна строка на пакет, пока идёт окно отмены; не вышло — строка с причиной, без связи
 * с кнопкой «Повторить». */
export function UndoToasts() {
  const { t } = useTranslation();
  const pending = usePending();
  const failures = useFailures();
  // время строк стоит, пока на них указатель или фокус; под указателем, который просто лежал здесь, оно идёт
  const stack = useRef<HTMLDivElement>(null);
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
      if (active?.closest('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      if (active === button.current) {
        // Resume the normal Tab order where the person left it.
        from?.focus({ preventScroll: true });
        document.removeEventListener("keydown", key);
      } else if (!e.shiftKey && active instanceof HTMLElement) {
        e.preventDefault();
        from = active;
        button.current.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [next]);
  const line = (p: Pending) => (
    <div key={p.id} className="undo">
      <span>{p.toast ?? t("write.saved", { what: p.what })}</span>
      {!p.brief && (
        <button type="button" ref={next === p.id ? button : undefined} onClick={() => undo(p.id)}>
          {p.button ?? t("write.undo")}
        </button>
      )}
    </div>
  );
  return (
    <div className="undo-stack" role="status" aria-live="polite" ref={stack}>
      {failures.map(({ id, text, go, calm, stays }) => (
        <div key={id} className={calm ? "undo" : "undo undo-failed"} role={calm ? undefined : "alert"}>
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
        </div>
      ))}
      {pending.filter((p) => !p.talk).map(line)}
      {/* they stand over the field of the talk, and here once its panel is folded (write.css) */}
      <div className="undo-stack__talk">{pending.filter((p) => p.talk).map(line)}</div>
    </div>
  );
}
