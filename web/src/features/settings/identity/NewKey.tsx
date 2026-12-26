// «Новый ключ»: new records get the new id, old records do not change. «Прежний украден» comes with net-6.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { InfoTip } from "../../../ui/InfoTip";
import { type Identity, isStale, keyError, withWindow } from "./api";
import { KeyDialog } from "./KeyDialog";

export function NewKey({
  onClose,
  onDone,
}: {
  onClose: () => void;
  /** null — the Profile was out of date: read it again */
  onDone: (next: Identity | null) => void;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const renew = async () => {
    setBusy(true);
    setFailure("");
    try {
      onDone(
        await withWindow("new", async (win) =>
          data(await api.POST("/identity/new", { body: { window: win } })),
        ),
      );
    } catch (e) {
      if (isStale(e)) onDone(null);
      else setFailure(keyError(e, t));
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
          <Button size="sm" isPending={busy} onPress={() => void renew()}>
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
