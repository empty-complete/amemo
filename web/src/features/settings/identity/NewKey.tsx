// «Новый ключ»: new records get the new id, old records do not change. «Прежний украден» comes with net-6.
import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { InfoTip } from "../../../ui/InfoTip";
import { type Identity, keyError, keyWindow } from "./api";
import { KeyDialog } from "./KeyDialog";

export function NewKey({ onClose, onDone }: { onClose: () => void; onDone: (next: Identity) => void }) {
  const { t } = useTranslation();
  const [win, setWin] = useState<string | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    keyWindow("new").then(setWin, (e) => setFailure(keyError(e, t)));
  }, [t]);
  const renew = async () => {
    if (!win) return;
    setBusy(true);
    setFailure("");
    try {
      onDone(data(await api.POST("/identity/new", { body: { window: win } })));
    } catch (e) {
      setFailure(keyError(e, t));
      setBusy(false);
    }
  };
  return (
    <KeyDialog
      title={t("identity.new_key")}
      busy={busy}
      onClose={onClose}
      actions={
        <>
          <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
            {t("identity.cancel")}
          </Button>
          <Button size="sm" isPending={busy} isDisabled={!win} onPress={() => void renew()}>
            {t("identity.new_key")}
          </Button>
        </>
      }
    >
      <p>
        {t("identity.new_line")}
        <InfoTip>{t("identity.new_info")}</InfoTip>
      </p>
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
    </KeyDialog>
  );
}
