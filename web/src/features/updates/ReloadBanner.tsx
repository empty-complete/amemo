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
  const update = s && opened && s.current !== opened ? s.current : undefined;
  const [closed, close] = useState<string>();
  if (!outdated && (!update || update === closed)) return null;
  return (
    <Toast className="undo" role="status" data-outdated={outdated || undefined}>
      <span>{t(outdated ? "error.code.session_old" : "updates.reload_text")}</span>
      <button type="button" onClick={() => window.location.reload()}>
        {t(outdated ? "region.reload" : "updates.reload")}
      </button>
      {!outdated && (
        <button type="button" aria-label={t("write.close")} onClick={() => close(update)}>
          <Icon name="cross" />
        </button>
      )}
    </Toast>
  );
}
