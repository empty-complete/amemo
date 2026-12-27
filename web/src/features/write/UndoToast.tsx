import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { dismissFailure, holdUndo, undo, useFailures, usePending } from "./submitQueue";
import "./write.css";

/** «Записано: вопрос · Отменить» — одна строка на пакет, пока идёт окно отмены; не вышло — строка с причиной, без связи
 * с кнопкой «Повторить». */
export function UndoToasts() {
  const { t } = useTranslation();
  const pending = usePending();
  const failures = useFailures();
  const button = useRef<HTMLButtonElement>(null);
  const latest = pending.at(-1);
  const next = latest?.apply && !latest.notice ? latest.id : undefined;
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
  return (
    <div className="undo-stack" role="status" aria-live="polite">
      {failures.map((f) => (
        <div key={f.id} className="undo undo-failed" role="alert">
          <span>{f.text}</span>
          <button
            type="button"
            onClick={() => {
              dismissFailure(f.id);
              f.again?.();
            }}
          >
            {t(f.again ? "write.again" : "write.close")}
          </button>
        </div>
      ))}
      {pending.map((p) => (
        // biome-ignore lint/a11y/noStaticElementInteractions: a pointer or the focus on it only holds its time
        <div
          key={p.id}
          className="undo"
          data-lived={p.apply ? (p.notice ? "notice" : "undo") : undefined}
          onPointerEnter={() => holdUndo(p.id, true)}
          onPointerLeave={(e) => holdUndo(p.id, e.currentTarget.contains(document.activeElement))}
          onFocus={() => holdUndo(p.id, true)}
          onBlur={(e) => holdUndo(p.id, e.currentTarget.matches(":hover"))}
        >
          <span>{p.toast ?? t("write.saved", { what: p.what })}</span>
          {!p.notice && (
            <button type="button" ref={next === p.id ? button : undefined} onClick={() => undo(p.id)}>
              {p.button ?? t("write.undo")}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
