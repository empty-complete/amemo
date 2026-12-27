import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { dismissFailure, standWhile, undo, useFailures, usePending } from "./submitQueue";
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
      {pending.map((p) => (
        <div key={p.id} className="undo">
          <span>{p.toast ?? t("write.saved", { what: p.what })}</span>
          <button type="button" onClick={() => undo(p.id)}>
            {p.button ?? t("write.undo")}
          </button>
        </div>
      ))}
    </div>
  );
}
