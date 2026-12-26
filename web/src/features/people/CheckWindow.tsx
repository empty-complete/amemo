// Окно «Проверить» (net-13): «Анна раньше, от 3 марта:» и текст прежней визитки — всегда прежней, не новой; «Новый id»
// со значком «скопировать»; одна строка «Найдите этот id там или спросите сами.»; «Один человек» и «Нет».
import { Button } from "@heroui/react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import type { PersonPage } from "./api";
import "./i18n/load";
import "./people.css";

type Claim = NonNullable<PersonPage["claim"]>;

const day = (iso: string, lang: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(lang, { day: "numeric", month: "long" });

export function CheckWindow({
  claim,
  newId,
  onSame,
  onNo,
  onClose,
}: {
  claim: Claim;
  newId: string;
  onSame: () => void;
  onNo: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const before = claim.before;
  return (
    <ModalOverlay isOpen onOpenChange={(o) => !o && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal people__modal">
        <Dialog className="modal__in people__card" aria-label={t("people.claim.check")}>
          <Heading slot="title">{t("people.claim.check")}</Heading>
          {before && (
            <>
              <p>
                {t("people.claim.before", {
                  name: before.name ?? claim.name ?? "",
                  date: day(before.at, i18n.language),
                })}
              </p>
              {before.about && <p className="people__abouttext">{before.about}</p>}
            </>
          )}
          <p className="people__id">
            {t("people.claim.new_id", { id: newId })}{" "}
            <IconButton
              icon="copy"
              label={t("people.claim.new_id", { id: "" })}
              onPress={() => void navigator.clipboard?.writeText(newId)}
            />
          </p>
          <p className="people__line">{t("people.claim.find")}</p>
          <div className="crymerge__actions">
            <Button size="sm" variant="ghost" onPress={onNo}>
              {t("people.claim.no")}
            </Button>
            <Button size="sm" variant="primary" onPress={onSame}>
              {t("people.claim.same")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
