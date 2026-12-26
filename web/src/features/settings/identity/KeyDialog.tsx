// One window of the private key (save, 12 words, enter, new): the same frame, a title, a line and the buttons.
import type { ReactNode } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import "../../write/write.css";
import "./identity.css";

export function KeyDialog({
  title,
  busy,
  onClose,
  children,
  actions,
}: {
  title: string;
  /** while a request runs the window does not close by Esc or a press outside */
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <ModalOverlay
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => !open && !busy && onClose()}
      className="modal-overlay"
    >
      <Modal className="modal keydlg">
        <Dialog className="modal__in">
          <Heading slot="title">{title}</Heading>
          <div className="keydlg__body">{children}</div>
          <div className="keydlg__actions">{actions}</div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
