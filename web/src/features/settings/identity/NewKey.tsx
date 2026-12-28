// «Новый ключ»: new records get the new id, old records do not change. «Прежний украден» (net-6): the old key does not
// sign the replace, the server shows the administrator «прежний украден».
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { Check } from "../../../ui/Check";
import { InfoTip } from "../../../ui/InfoTip";
import { type Identity, isStale, keyError, withWindow } from "./api";
import { KeyDialog } from "./KeyDialog";

export function NewKey({
  onClose,
  onDone,
  stolen: stolenAtFirst = false,
  unsaved = false,
}: {
  onClose: () => void;
  /** opened from the result of «Отозвать» of a key that was never saved: «Прежний украден» is ticked */
  stolen?: boolean;
  unsaved?: boolean;
  /** null — the Profile was out of date: read it again */
  onDone: (next: Identity | null) => void;
}) {
  const { t } = useTranslation();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [stolen, setStolen] = useState(stolenAtFirst);
  const renew = async () => {
    setBusy(true);
    setFailure("");
    try {
      onDone(
        await withWindow("new", async (win) =>
          data(await api.POST("/identity/new", { body: { window: win, stolen } })),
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
          <Button
            size="sm"
            variant={unsaved ? "danger" : "primary"}
            isPending={busy}
            onPress={() => void renew()}
          >
            {t("identity.new_key")}
          </Button>
        </>
      }
    >
      <p>
        {t("identity.new_line")}
        <InfoTip>{t("identity.new_info")}</InfoTip>
      </p>
      <Check checked={stolen} onChange={setStolen} disabled={busy}>
        {t("identity.stolen")}
      </Check>
      {unsaved && <p>{t("identity.unsaved")}</p>}
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
    </KeyDialog>
  );
}
