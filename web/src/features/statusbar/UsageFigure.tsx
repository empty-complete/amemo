// Расход лимита в строке учётной записи провайдера (настройки Каталиста): полоса, «Использовано 33 %» самого
// израсходованного окна и время до его сброса. Нет цифр — ничего. Вставляется одной строкой:
// <UsageFigure provider={p.id} />.
import { useTranslation } from "react-i18next";
import { fullest, LIMIT_WARNING, untilReset, useUsage, windowWords } from "./limits";
import { Meter } from "./SmallWindow";
import "./statusbar.css";

export function UsageFigure({ provider }: { provider: string }) {
  const { t } = useTranslation();
  const { shown } = useUsage();
  const p = shown.find((x) => x.provider === provider);
  if (!p) return null;
  const top = fullest(p);
  const left = p.state === "unavailable" ? "" : untilReset(t, top.resets_at);
  const high = p.state !== "unavailable" && top.percent >= LIMIT_WARNING;
  const words = p.windows.map((w) => windowWords(t, w)).join(". ");
  return (
    <span className="usagefig" data-high={high || undefined}>
      <span className="usagefig__line">
        <Meter percent={top.percent} high={high} />
        <span className="usagefig__pct">{t("statusbar.used_share", { percent: top.percent })}</span>
      </span>
      {left && <span className="usagefig__reset">{t("statusbar.resets_in", { time: left })}</span>}
      <span className="sr-only">{words}</span>
    </span>
  );
}
