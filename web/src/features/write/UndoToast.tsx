import { useTranslation } from "react-i18next";
import { dismissFailure, undo, useFailures, usePending } from "./submitQueue";
import "./write.css";

/** «Записано: вопрос · Отменить» — одна строка на пакет, пока идёт окно отмены; не вышло — строка с причиной, без связи
 * с кнопкой «Повторить». */
export function UndoToasts() {
  const { t } = useTranslation();
  const pending = usePending();
  const failures = useFailures();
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
        <div key={p.id} className="undo">
          <span>{p.toast ?? t("write.saved", { what: p.what })}</span>
          {!p.notice && (
            <button type="button" onClick={() => undo(p.id)}>
              {p.button ?? t("write.undo")}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
