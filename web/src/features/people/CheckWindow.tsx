// Окно «Проверить» (net-13): «Анна раньше, от 3 марта:» и прежняя Pass Card — всегда прежняя, не новая; «Новый id» со
// значком «скопировать»; одна строка «Найдите этот id там или спросите сами.»; «Один человек» и «Нет».
import { Button } from "@heroui/react";
import { Dialog, Heading } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { dayText } from "../../ui/format";
import { Window } from "../../ui/Window";
import { shownId } from "../settings/identity/api";
import type { PersonPage } from "./api";
import { CopyId } from "./CopyId";
import { PassCard } from "./lazy";
import "./i18n/load";
import "./people.css";

type Claim = NonNullable<PersonPage["claim"]>;

const day = (iso: string, lang: string) => dayText(`${iso}T00:00:00`, lang);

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
    <Window onOpenChange={(o) => !o && onClose()} isDismissable className="modal people__modal">
      <Dialog className="modal__in" aria-label={t("people.claim.check")}>
        <Heading slot="title">{t("people.claim.check")}</Heading>
        {before && (
          <>
            <p>
              {t("people.claim.before", {
                name: before.name ?? claim.name ?? "",
                date: day(before.at, i18n.language),
              })}
            </p>
            <div className="people__own">
              <PassCard
                name={before.name ?? claim.name ?? ""}
                about={before.about}
                site={before.site}
                link={before.link}
                id={claim.was}
                issued={before.at}
                verified={!!before.verified}
                sig={before.sig}
              />
            </div>
          </>
        )}
        <p className="people__id">
          <CopyId id={newId}>{t("people.claim.new_id", { id: shownId(newId) })}</CopyId>
        </p>
        <p className="people__line">{t("people.claim.find")}</p>
        <div className="people__acts">
          <Button size="sm" variant="ghost" onPress={onNo}>
            {t("people.claim.no")}
          </Button>
          <Button size="sm" variant="primary" onPress={onSame}>
            {t("people.claim.same")}
          </Button>
        </div>
      </Dialog>
    </Window>
  );
}
