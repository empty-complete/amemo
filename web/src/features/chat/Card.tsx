// The one frame of everything Catalyst shows or asks in the talk: a title, its lines, the technical lines under
// «Подробнее» and the buttons at the lower right, one filled at most. It does not know what stands above it.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Fold } from "../../ui/Fold";
import "../keeper/catalyst-ui.css";
import "./dialogue-i18n/CatalystTexts";
import "./i18n/load";
import "./card.css";

export function Card({
  title,
  label,
  className,
  children,
}: {
  title?: ReactNode;
  /** Its name for the reader: a card that asks is a region of its own, an answer is an article. */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  const Frame = label ? "section" : "article";
  return (
    <Frame className={`cat-ui cat-card${className ? ` ${className}` : ""}`} aria-label={label}>
      {title && <h4>{title}</h4>}
      {children}
    </Frame>
  );
}

/** What only an attentive reader wants: how it was made and counted. */
export function More({
  children,
  open,
  onOpenChange,
}: {
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Fold
      summary={t("dialogue.revision_details")}
      level={4}
      className="cat-more"
      open={open}
      onOpenChange={onOpenChange}
    >
      {children}
    </Fold>
  );
}

/** The buttons of a card, the main one first. */
export function Acts({ children }: { children: ReactNode }) {
  return <div className="cat-acts">{children}</div>;
}
