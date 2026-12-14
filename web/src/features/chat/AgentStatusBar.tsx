import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { clientName, keeperOf, useConnections } from "./api";
import "./chat.css";

export function AgentStatusBar() {
  const { t } = useTranslation();
  const { query, owner, session } = useConnections();
  const paused = session.fetchStatus === "paused" || query.fetchStatus === "paused";
  if (!owner && !session.isError && !paused) return null;
  const keeper = keeperOf(query.data);
  const activity = query.data?.activity;
  const error = query.error ?? session.error;
  let state = activity?.state ?? (keeper ? "idle" : "disconnected");
  if (error) state = error instanceof ApiError && error.status === 0 ? "offline" : "error";
  if (paused) state = "offline";
  const label = !paused && !error && query.isPending ? t("chat.loading") : t(`chat.activity.${state}`);
  return (
    <footer className="keeper-status" data-state={state}>
      <div
        className="keeper-status__line"
        title={
          activity?.reason ? t(`maintenance.reason.${activity.reason}`, { defaultValue: label }) : undefined
        }
      >
        <CatalystCrystal size={16} />
        <span className="keeper-status__name">{t("chat.title")}</span>
        {keeper && (
          <span className="keeper-status__client" title={keeper.model}>
            {clientName(keeper.client)}
          </span>
        )}
        <span role="status">{label}</span>
      </div>
    </footer>
  );
}
