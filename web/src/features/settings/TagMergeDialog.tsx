// Confirm a tag merge (spec 2026-12-21-amemo-tag-management-design): the service named the tag that already has the
// typed name (409 tag_exists, target, with the records it changes and leaves); the person confirms exactly that
// target. One line of what happens, one warning.
import { Button } from "@heroui/react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import "../crystals/crystals.css";

export function TagMergeDialog({
  from,
  change,
  stay,
  target,
  busy,
  failure,
  onCancel,
  onConfirm,
}: {
  from: string;
  /** Records the merge rewrites, and records that keep from (a cloud crystal, an edit awaiting a decision). */
  change: number;
  stay: number;
  /** The tag the service named: its exact spelling goes back with merge true. */
  target: string;
  busy: boolean;
  failure: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && !busy && onCancel()}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      className="modal-overlay"
    >
      <Modal className="modal crymerge">
        <Dialog className="modal__in" role="alertdialog" aria-describedby="tagmerge-text">
          <Heading slot="title">{t("tags.merge_title", { from, to: target })}</Heading>
          <p id="tagmerge-text" className="crymerge__text">
            {t("tags.merge_text", { from, to: target, count: change })}
            {stay > 0 && ` ${t("tags.merge_stay", { from, count: stay })}`}
          </p>
          <p className="crymerge__warn">
            <Icon name="warn" />
            <span>{t("tags.merge_warn")}</span>
          </p>
          {failure && (
            <p className="crymerge__error" role="alert">
              {failure}
            </p>
          )}
          <div className="crymerge__actions">
            {/* the safe choice takes the focus in a confirmation that cannot be undone */}
            <Button size="sm" variant="ghost" autoFocus onPress={onCancel} isDisabled={busy}>
              {t("crystals.cancel")}
            </Button>
            <Button size="sm" isPending={busy} onPress={onConfirm}>
              <Icon name="merge" />
              {t("tags.merge_do")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
