// Рекомендация Каталиста у пункта очереди (спецификация 2026-12-15, раздел 2): что он советует, уверен ли и почему.
// Она ничего не меняет — решает человек; плашка только показывает совет.
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";

export type Rec =
  | { recommend: "accept" | "reject"; sure: boolean; reason: string; quote?: string | null }
  | null
  | undefined;

/** Короткая плашка в строке очереди: значок Каталиста, «принять» или «отклонить»; причина — в подсказке. */
export function RecChip({ rec }: { rec: Rec }) {
  const { t } = useTranslation();
  if (!rec) return null;
  const what = t(rec.recommend === "accept" ? "review.rec_accept" : "review.rec_reject");
  const sure = t(rec.sure ? "review.sure" : "review.unsure");
  return (
    <span
      className="recchip"
      data-recommend={rec.recommend}
      data-sure={rec.sure || undefined}
      data-tip={`${what} · ${sure}: ${rec.reason}`}
    >
      <Icon name="crystal" size={12} />
      <span className="sr-only">{t("review.rec_title")}: </span>
      {what}
      {!rec.sure && <span className="recchip__unsure">?</span>}
    </span>
  );
}

/** Рекомендация на экране пункта: совет, уверенность и причина одной фразой. */
export function RecPanel({ rec, onTake }: { rec: Rec; onTake?: () => void }) {
  const { t } = useTranslation();
  if (!rec) return null;
  return (
    <section className="widget recpanel" aria-label={t("review.rec_title")}>
      <h2>
        <Icon name="crystal" />
        {t("review.rec_title")}
      </h2>
      <p>
        <strong>{t(rec.recommend === "accept" ? "review.rec_accept" : "review.rec_reject")}</strong>
        <span className="muted"> · {t(rec.sure ? "review.sure" : "review.unsure")}</span>
      </p>
      <p>{rec.reason}</p>
      {rec.quote && (
        <p className="muted">
          {t("review.rec_quote")}: «{rec.quote}»
        </p>
      )}
      {onTake && (
        <button type="button" className="pillbtn" onClick={onTake} aria-keyshortcuts="A">
          {t("review.rec_take")}
        </button>
      )}
    </section>
  );
}
