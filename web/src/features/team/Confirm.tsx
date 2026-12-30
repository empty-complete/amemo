// One question before an action that takes something away or costs something: it says what happens, once.
import { Button } from "@heroui/react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { Window, WindowFoot } from "../../ui/Window";
import { Guard, useLoss } from "../connections/Guard";
import { teamError } from "./words";
import "../settings/i18n/load";
import "./i18n/load";
import "./team-dialogs.css";

export function Confirm({
  title,
  text,
  extra,
  action,
  onClose,
  run,
  children,
  ready = true,
  dirty = false,
  calm,
}: {
  title: string;
  text?: string | string[];
  extra?: string;
  /** More of the dialog under the text: a box such as «Вошли за 7 дней». */
  children?: ReactNode;
  /** The words of the confirm button. */
  action: string;
  onClose: () => void;
  run: () => Promise<unknown>;
  /** false — the action waits (fresh data for the dialog is on its way). */
  ready?: boolean;
  /** Something is typed in it: closing asks first. */
  dirty?: boolean;
  /** Nothing goes for good: the confirm button is not red. */
  calm?: boolean;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const lines = Array.isArray(text) ? text : text ? [text] : undefined;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const guard = useLoss(dirty, onClose);
  const go = async () => {
    setBusy(true);
    setFailure("");
    try {
      await run();
      onClose();
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
      setBusy(false);
    }
  };
  return (
    <Window
      title={title}
      role="alertdialog"
      describedBy={lines?.map((_, i) => `${ids}-text-${i}`).join(" ")}
      busy={busy}
      onOpenChange={(open) => !open && guard.close()}
    >
      {lines?.map((line, i) => (
        <p key={line} id={`${ids}-text-${i}`} className="teamdlg__muted">
          {line}
        </p>
      ))}
      {extra && <p className="teamdlg__note">{extra}</p>}
      {children}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <WindowFoot>
        {guard.asking ? (
          <Guard size="sm" text={t("storage.lose_text")} back={guard.back} onClose={onClose} />
        ) : (
          <>
            <Button size="sm" variant="ghost" onPress={guard.close} isDisabled={busy}>
              {t("team.cancel")}
            </Button>
            <Button
              size="sm"
              variant={calm ? "primary" : "danger"}
              isPending={busy || !ready}
              isDisabled={!ready}
              onPress={() => void go()}
            >
              {action}
            </Button>
          </>
        )}
      </WindowFoot>
    </Window>
  );
}
