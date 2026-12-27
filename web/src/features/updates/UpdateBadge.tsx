import { useTranslation } from "react-i18next";
import { settingsWindow } from "../settings/store";
import { useUpdates } from "./updates";
// the chip and the banner live in the shell, not in the lazy settings part that imports updates.css too
import "./updates.css";

/** Значок в верхней строке — только когда есть что сказать: установлено и ждёт перезапуска или не встало. */
export function UpdateBadge() {
  const { t } = useTranslation();
  const s = useUpdates().data;
  if (!s) return null;
  const waits = s.state === "ready" || s.state === "restarting";
  if (!waits && s.state !== "failed" && !s.rolled_back) return null;
  return (
    <button
      type="button"
      className="updchip"
      data-kind={waits ? "ready" : "failed"}
      title={t("updates.badge_details")}
      onClick={() => settingsWindow.open("updates")}
    >
      {t(waits ? `updates.state_${s.state}` : "updates.state_failed")}
    </button>
  );
}
