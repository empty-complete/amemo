// Числа кристалла в ответе Каталиста: каждое — ссылка туда, где с ним работают, подпись — слово из словаря,
// пояснение в одно предложение — по наведению. Большая очередь проверки — две кнопки, которые её уменьшают.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { settingsWindow } from "../settings/store";
import type { Turn } from "./api";

type Stats = NonNullable<Turn["statistics"]>;
const ROWS = ["atoms", "objects", "links", "review_open", "pending_proposals"] as const;
const TARGET = {
  atoms: { to: "/records" },
  objects: { to: "/base" },
  links: { to: "/", search: { view: "map" } },
  review_open: { to: "/review" },
} as const;
/** Очередь больше этого — ответ предлагает её разобрать (как REVIEW_LARGE службы). */
export const REVIEW_LARGE = 100;

export function StatsCard({ stats }: { stats: Stats }) {
  const { t, i18n } = useTranslation();
  const rows = ROWS.filter((k) => typeof stats[k] === "number");
  return (
    <>
      <dl className="keeper-counts" aria-label={t("chat.statistics")}>
        {rows.map((field) => {
          const count = (stats[field] as number).toLocaleString(i18n.language);
          const hint = t(`chat.counts.${field}_hint`);
          const target = field === "pending_proposals" ? null : TARGET[field];
          return (
            <div key={field} title={hint}>
              <dt>
                {t(`chat.counts.${field}`)}
                <span className="sr-only"> — {hint}</span>
              </dt>
              <dd>
                {target ? (
                  <Link className="keeper-counts__link" {...(target as { to: "/review" })}>
                    {count}
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="keeper-counts__link"
                    onClick={() => settingsWindow.open("keeper")}
                  >
                    {count}
                  </button>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {stats.review_open > REVIEW_LARGE && (
        <div className="keeper-counts__actions">
          <Link className="chat-textbtn" to="/review">
            {t("chat.counts.open_review")}
          </Link>
          <button type="button" className="chat-textbtn" onClick={() => settingsWindow.open("keeper")}>
            {t("chat.counts.independent")}
          </button>
          <span className="chat-note">{t("keeper.independent_info")}</span>
        </div>
      )}
    </>
  );
}
