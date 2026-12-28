import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { useOutdated } from "../../api/renew";
import { useOpenedVersion, useUpdates } from "./updates";
// the banner lives in the shell, not in the lazy settings part that imports updates.css too
import "./updates.css";

/** Служба перезапустилась на новой версии, а страница открыта со старой — предложить перезагрузить. То же, когда новая
 * cookie не помогла окну (api/renew.ts): кнопка одна на все строки «Окно устарело.» без своей. */
export function ReloadBanner() {
  const { t } = useTranslation();
  const s = useUpdates().data;
  const opened = useOpenedVersion();
  const outdated = useOutdated();
  const updated = !!s && !!opened && s.current !== opened;
  if (!updated && !outdated) return null;
  return (
    <div className="updbanner" role="status" data-outdated={!updated || undefined}>
      <span>{updated ? t("updates.reload_text", { v: s.current }) : t("error.code.session_old")}</span>
      <Button size="sm" className="pillbtn" onPress={() => window.location.reload()}>
        {t(updated ? "updates.reload" : "region.reload")}
      </Button>
    </div>
  );
}
