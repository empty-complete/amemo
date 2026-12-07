import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { clientName, keeperOf, useConnections } from "./api";
import "./chat.css";

export function AgentStatusBar({ onOpen, open = false }: { onOpen?: () => void; open?: boolean } = {}) {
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
      <button
        type="button"
        className="keeper-status__button"
        onClick={onOpen}
        aria-expanded={open}
        aria-controls={open ? "agent-chat-panel" : undefined}
        title={
          activity?.reason ? t(`maintenance.reason.${activity.reason}`, { defaultValue: label }) : undefined
        }
      >
        <span aria-hidden="true" className="keeper-status__light" />
        <span className="keeper-status__name">{t("chat.title")}</span>
        {keeper && (
          <span className="keeper-status__client" title={keeper.model}>
            {clientName(keeper.client)}
          </span>
        )}
        <span role="status">{label}</span>
      </button>
    </footer>
  );
}
