// «Сохранить ключ»: two password fields, the file into the place the person picks, then /identity/saved with the
// password from «Ещё раз». Cancel of the save window changes nothing: the key stays «не сохранён». A saved key has no
// fields: «Сохранить» gives the same file again (spec 2026-12-24-amemo-person-keys-design, «Окно «Сохранить ключ»»).
import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { InfoTip } from "../../../ui/InfoTip";
import { fileName, type Identity, keyError, keyWindow, length, MIN_PASSWORD, saveKeyFile } from "./api";
import { KeyDialog } from "./KeyDialog";

export function SaveKey({
  shown,
  locked,
  onClose,
  onSaved,
}: {
  shown: string;
  locked: boolean;
  onClose: () => void;
  onSaved: (next: Identity | null, line: string) => void;
}) {
  const { t } = useTranslation();
  const [win, setWin] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    keyWindow("save").then(setWin, (e) => setFailure(keyError(e, t)));
  }, [t]);
  const short = MIN_PASSWORD - length(password);
  const hint = locked
    ? ""
    : password && short > 0
      ? t("identity.short", { count: short })
      : again && again !== password
        ? t("identity.differ")
        : "";
  const ready = !!win && (locked || (short <= 0 && again === password));
  const save = async () => {
    if (!win || !ready) return;
    setBusy(true);
    setFailure("");
    try {
      const written = await saveKeyFile(win, shown, locked ? undefined : password);
      if (!written) return; // the save window was cancelled: nothing changed
      const next = locked
        ? null
        : data(await api.POST("/identity/saved", { body: { window: win, password: again } }));
      onSaved(next, t("identity.file_saved", { file: fileName(shown) }));
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const error = failure || hint;
  return (
    <KeyDialog
      title={t("identity.save")}
      busy={busy}
      onClose={onClose}
      actions={
        <>
          <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
            {t("identity.cancel")}
          </Button>
          <Button size="sm" isPending={busy} isDisabled={!ready} onPress={() => void save()}>
            {t("identity.save")}
          </Button>
        </>
      }
    >
      <p>{t("identity.only_you")}</p>
      {!locked && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            <span className="settings__label">
              {t("identity.password")}
              <InfoTip>{t("identity.forgotten")}</InfoTip>
            </span>
            <input
              className="fld"
              type="password"
              autoComplete="new-password"
              // biome-ignore lint/a11y/noAutofocus: the window opens on the person's press; the password comes first
              autoFocus
              value={password}
              aria-invalid={!!error || undefined}
              onChange={(e) => {
                setPassword(e.target.value);
                setFailure("");
              }}
            />
          </label>
          <label>
            {t("identity.again")}
            <input
              className="fld"
              type="password"
              autoComplete="new-password"
              value={again}
              onChange={(e) => {
                setAgain(e.target.value);
                setFailure("");
              }}
            />
          </label>
          <button type="submit" hidden />
        </form>
      )}
      {error && (
        <p className="fielderr" role="alert">
          {error}
        </p>
      )}
    </KeyDialog>
  );
}
