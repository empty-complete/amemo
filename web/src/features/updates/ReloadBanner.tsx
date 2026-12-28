import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOutdated } from "../../api/renew";
import { Icon } from "../../ui/icons";
import { Toast } from "../write/UndoToast";
import { useOpenedVersion, useUpdates } from "./updates";
/** Служба перезапустилась на новой версии, а страница открыта со старой — предложить перезагрузить. То же, когда новая
 * cookie не помогла окну (api/renew.ts): кнопка одна на все строки «Окно устарело.» без своей. */
export function ReloadBanner() {
  const { t } = useTranslation();
  const s = useUpdates().data;
  const opened = useOpenedVersion();
  const outdated = useOutdated();
  const updated = !!s && !!opened && s.current !== opened;
  const [closed, close] = useState<string>();
  const notice = updated ? s.current : outdated ? "outdated" : undefined;
  if (!notice || notice === closed) return null;
  return (
    <Toast className="undo" role="status" data-outdated={!updated || undefined}>
      <span>{t(updated ? "updates.reload_text" : "error.code.session_old")}</span>
      <button type="button" onClick={() => window.location.reload()}>
        {t(updated ? "updates.reload" : "region.reload")}
      </button>
      <button type="button" aria-label={t("write.close")} onClick={() => close(notice)}>
        <Icon name="cross" />
      </button>
    </Toast>
  );
}
