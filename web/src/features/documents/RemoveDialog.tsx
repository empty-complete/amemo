// The question of «Убрать» (lit-17b): «Убрать 3 документа?» and «Текст страниц забудется.». A refusal names the
// records that cite the choice («Записи: 14»), and nothing is removed then.
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import type { DocumentRowData } from "./useDocuments";

export function RemoveDialog({
  rows,
  onClose,
  onDone,
}: {
  rows: DocumentRowData[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const remove = useMutation({
    mutationFn: async () =>
      data(await api.POST("/documents/remove", { body: { ids: rows.map((r) => r.id) } })),
    onSuccess: onDone,
  });
  const err = remove.error;
  const cited =
    err instanceof ApiError && err.code === "document_cited" ? Number(err.extra.records ?? 0) : null;
  const busy = remove.isPending;
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && !busy && onClose()}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      className="modal-overlay"
    >
      <Modal className="modal docs-remove">
        <Dialog className="modal__in" role="alertdialog" aria-describedby="docs-remove-text">
          <Heading slot="title">{t("docs.remove.title", { count: rows.length })}</Heading>
          <p id="docs-remove-text">{t("docs.remove.text")}</p>
          {cited !== null && <p role="alert">{t("docs.records", { count: cited })}</p>}
          {err && cited === null && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
          <div className="docs-remove__actions">
            {/* the safe choice takes the focus */}
            <Button size="sm" variant="ghost" autoFocus onPress={onClose} isDisabled={busy}>
              {t("crystals.cancel")}
            </Button>
            <Button size="sm" variant="danger" isPending={busy} onPress={() => remove.mutate()}>
              <Icon name="archive" />
              {t("docs.do.remove")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
