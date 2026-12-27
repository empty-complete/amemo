// One confirmation for a destructive action of the team section: it says what happens, once.
import { Button } from "@heroui/react";
import { type ReactNode, useId, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { teamError } from "./words";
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
}: {
  title: string;
  text: string;
  extra?: string;
  /** More of the dialog under the text: a box such as «Вошли за 7 дней». */
  children?: ReactNode;
  /** The words of the confirm button. */
  action: string;
  onClose: () => void;
  run: () => Promise<unknown>;
  /** false — the action waits (fresh data for the dialog is on its way). */
  ready?: boolean;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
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
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && !busy && onClose()}
      isDismissable
      className="modal-overlay"
    >
      <Modal className="modal teamdlg">
        <Dialog className="modal__in" role="alertdialog" aria-describedby={`${ids}-text`}>
          <Heading slot="title">{title}</Heading>
          <p id={`${ids}-text`} className="teamdlg__muted">
            {text}
          </p>
          {extra && <p className="teamdlg__note">{extra}</p>}
          {children}
          {failure && (
            <p className="crymerge__error" role="alert">
              {failure}
            </p>
          )}
          <div className="crymerge__actions">
            <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
              {t("team.cancel")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              isPending={busy || !ready}
              isDisabled={!ready}
              onPress={() => void go()}
            >
              {action}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
