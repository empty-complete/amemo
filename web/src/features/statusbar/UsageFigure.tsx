// Расход лимита в строке учётной записи провайдера (настройки Каталиста): полоса, «Использовано 33 %» самого
// израсходованного окна и время до его сброса. Нет цифр — ничего. Вставляется одной строкой:
// <UsageFigure provider={p.id} />.
import { useTranslation } from "react-i18next";
import { fullest, untilReset, useUsage, windowWords } from "./usage";
import "./statusbar.css";

export function UsageFigure({ provider }: { provider: string }) {
  const { t } = useTranslation();
  const { shown } = useUsage();
  const p = shown.find((x) => x.provider === provider);
  if (!p) return null;
  const top = fullest(p);
  const left = untilReset(t, top.resets_at);
  const words = p.windows.map((w) => windowWords(t, w)).join(". ");
  return (
    <span className="usagefig" title={words}>
      <span className="usagefig__line">
        <span className="sbar__meter" aria-hidden="true" data-high={top.percent >= 80 || undefined}>
          <span style={{ width: `${top.percent}%` }} />
        </span>
        <span className="usagefig__pct">{t("statusbar.used_share", { percent: top.percent })}</span>
      </span>
      {left && <span className="usagefig__reset">{t("statusbar.resets_in", { time: left })}</span>}
      <span className="sr-only">{words}</span>
    </span>
  );
}
