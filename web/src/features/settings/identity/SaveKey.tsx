// «Сохранить ключ»: two password fields, the file into the place the person picks, then /identity/saved with the
// password from «Ещё раз». Cancel of the save window changes nothing: the key stays «не сохранён». A saved key has no
// fields: «Сохранить» gives the same file again (spec 2026-12-24-amemo-person-keys-design, «Окно «Сохранить ключ»»).
import { Button } from "@heroui/react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { ApiError } from "../../../api/errors";
import { InfoTip } from "../../../ui/InfoTip";
import { Row } from "../Row";
import {
  fileName,
  type Identity,
  isStale,
  keyError,
  length,
  MIN_PASSWORD,
  saveKeyFile,
  withWindow,
} from "./api";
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
  const field = useId();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const short = MIN_PASSWORD - length(password);
  // each line stands under its own field
  const tooShort = !locked && password && short > 0 ? t("identity.short", { count: short }) : "";
  const differ = !locked && !tooShort && again && again !== password ? t("identity.differ") : "";
  const ready = locked || (short <= 0 && again === password);
  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setFailure("");
    try {
      // the value is taken at the press; save and saved use the same one (the document waits in it)
      const next = await withWindow("save", async (win) => {
        if (!(await saveKeyFile(win, shown, locked ? undefined : password))) return undefined; // cancelled
        if (locked) return null;
        return data(await api.POST("/identity/saved", { body: { window: win, password: again } }));
      });
      if (next === undefined) return; // the save window was cancelled: nothing changed
      onSaved(next, t("identity.file_saved", { file: fileName(shown) }));
    } catch (e) {
      if (isStale(e))
        onSaved(null, ""); // the Profile was out of date: read it again, say nothing
      // the file could not be written where the person chose: the computer, not the service, said no
      // (no connection is a TypeError of fetch: the usual offline line)
      else
        setFailure(e instanceof ApiError || e instanceof TypeError ? keyError(e, t) : t("identity.no_work"));
    } finally {
      setBusy(false);
    }
  };
  const error = failure || differ;
  return (
    <KeyDialog
      title={t("identity.save_key")}
      guard={password || again ? t("identity.lose_text") : undefined}
      busy={busy}
      onClose={onClose}
      actions={(cancel) => (
        <>
          <Button size="sm" variant="ghost" onPress={cancel} isDisabled={busy}>
            {t("identity.cancel")}
          </Button>
          <Button size="sm" isPending={busy} isDisabled={!ready} onPress={() => void save()}>
            {t("identity.save")}
          </Button>
        </>
      )}
    >
      <Row label={t("identity.file")} value={fileName(shown)} info={t("identity.only_you")} />
      {!locked && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="keydlg__line">
            <label htmlFor={field}>{t("identity.password")}</label>
            <InfoTip tone="warning">{t("identity.forgotten")}</InfoTip>
          </div>
          <div className="keydlg__field">
            <input
              id={field}
              className="fld"
              type="password"
              autoComplete="new-password"
              // biome-ignore lint/a11y/noAutofocus: the window opens on the person's press; the password comes first
              autoFocus
              value={password}
              aria-invalid={!!tooShort || undefined}
              onChange={(e) => {
                setPassword(e.target.value);
                setFailure("");
              }}
            />
            {tooShort && (
              <span className="fielderr" role="alert">
                {tooShort}
              </span>
            )}
          </div>
          <label>
            {t("identity.again")}
            <input
              className="fld"
              type="password"
              autoComplete="new-password"
              value={again}
              aria-invalid={!!differ || undefined}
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
