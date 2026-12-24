// Числа кристалла в ответе Каталиста: каждое — ссылка туда, где с ним работают, подпись — слово из словаря,
// пояснение в одно предложение — по наведению. Большая очередь проверки — ссылка на неё и запуск обхода.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useMaintenance, useMaintenanceActions } from "../maintenance/api";
import { VerifyOffer } from "../review/VerifyOffer";
import { settingsWindow } from "../settings/store";
import type { Turn } from "./api";
import "./i18n/load";

type Stats = NonNullable<Turn["statistics"]>;
const ROWS = [
  "atoms",
  "objects",
  "links",
  "review_open",
  "pending_proposals",
] as const;
const TARGET = {
  atoms: { to: "/records" },
  objects: { to: "/base" },
  links: { to: "/", search: { view: "map" } },
  review_open: { to: "/review" },
} as const;
/** Очередь больше этого — ответ предлагает её разобрать (как REVIEW_LARGE службы). */
export const REVIEW_LARGE = 100;

/** Большая очередь и проверка записей в обходе включена: запустить обход, чтобы Каталист её разобрал. */
function RunReview() {
  const { t } = useTranslation();
  const m = useMaintenance();
  const act = useMaintenanceActions();
  const s = m.data;
  if (!s) return null;
  if (!s.catalyst_verifies)
    return <VerifyOffer className="verifyoffer--chat" />;
  if (act.run.isSuccess)
    return <span className="muted">{t("keeper.run_started")}</span>;
  return (
    <button
      type="button"
      className="chat-textbtn"
      title={t("chat.counts.run_review_hint")}
      disabled={act.run.isPending || s.state === "running" || s.paused}
      onClick={() => act.run.mutate()}
    >
      {t("chat.counts.run_review")}
    </button>
  );
}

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
                  <Link
                    className="keeper-counts__link"
                    {...(target as { to: "/review" })}
                  >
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
          <RunReview />
        </div>
      )}
    </>
  );
}
