// Сначала два номера, затем прежняя карточка, по которой можно их сверить.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { Window, WindowFoot } from "../../ui/Window";
import { shownId } from "../settings/identity/api";
import type { PersonPage } from "./api";
import { CopyId } from "./CopyId";
import { PassCard } from "./lazy";
import "./i18n/load";
import "./people.css";

type Claim = NonNullable<PersonPage["claim"]>;

export function Numbers({ claim }: { claim: Claim }) {
  const { t } = useTranslation();
  return (
    <div>
      <p className="people__id">
        <CopyId id={claim.id}>{t("people.claim.new_id", { id: shownId(claim.id) })}</CopyId>
      </p>
      <p className="people__id">
        <CopyId id={claim.was}>{t("people.claim.old_id", { id: shownId(claim.was) })}</CopyId>
      </p>
    </div>
  );
}

export function CheckWindow({
  claim,
  question,
  onSame,
  onNo,
  onClose,
}: {
  claim: Claim;
  question: string;
  onSame: () => void;
  onNo: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const before = claim.before;
  return (
    <Window title={question} onOpenChange={(o) => !o && onClose()}>
      <Numbers claim={claim} />
      {before && (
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
      )}
      <WindowFoot>
        <Button size="sm" variant="ghost" onPress={onNo}>
          {t("people.claim.no")}
        </Button>
        <Button size="sm" variant="primary" onPress={onSame}>
          {t("people.claim.same")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
