// The header of a document card (literature, lit-18; design 5.6, 5.7, 12): the title, «Черновик» or «Проверено»,
// «Неполная: нет года», «Известно только имя файла.» when nothing else is known, the reference, «Верно» and «Править»,
// and the buttons later parts add as files in card/header (slots.ts). A card of a cloud crystal has no «Верно»: the
// server sets its status there (5.7); a mark set at home goes with the next version.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import { nameOnly, referenceText, yearOf } from "./bib";
import { type CardInfo, headerSlots } from "./slots";
import "../i18n/load";

export function CardHeader({
  card,
  label,
  editing,
  busy,
  onCorrect,
  onEdit,
}: {
  card: CardInfo;
  /** None inside the page of a record: the note has the title. */
  label?: string;
  editing: boolean;
  busy?: boolean;
  /** None: no «Верно» (a record without bib is not a card yet). */
  onCorrect?: () => void;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const reference = referenceText(card.bib);
  const onlyName = nameOnly(card.bib);
  return (
    <header className="card-head">
      <p className="card-head__marks">
        <span className={`card-mark card-mark-${card.status}`}>
          {card.status === "checked" && <Icon name="tick" size={12} />}
          {t(card.status === "checked" ? "docs.card.checked" : "docs.card.draft")}
        </span>
        {!onlyName && !yearOf(card.bib) && (
          <span className="card-mark muted">{t("docs.card.incomplete")}</span>
        )}
      </p>
      {label !== undefined && (
        <h1 id="card-title" className="title">
          {label}
        </h1>
      )}
      {onlyName ? (
        <p className="muted card-head__line">{t("docs.card.name_only")}</p>
      ) : (
        reference && (
          <p className="card-head__line">
            <span className="muted">{t("docs.card.reference")}: </span>
            {reference}
          </p>
        )
      )}
      <div className="card-head__do">
        {card.status !== "checked" && !card.cloud && onCorrect && (
          <Button size="sm" variant="secondary" onPress={onCorrect} isDisabled={busy}>
            <Icon name="tick" />
            {t("docs.card.do.correct")}
          </Button>
        )}
        {!editing && (
          <Button size="sm" variant="ghost" onPress={onEdit} isDisabled={busy}>
            <Icon name="pencil" />
            {t("docs.card.do.edit")}
          </Button>
        )}
        {headerSlots.map((Slot, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the slots are fixed when the module loads
          <Slot key={i} card={card} />
        ))}
      </div>
    </header>
  );
}
