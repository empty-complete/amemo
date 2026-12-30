// The one frame of everything Catalyst shows or asks in the talk: a title, its lines, the technical lines under
// «Подробнее» and the buttons at the lower right, one filled at most; × of one that asks is in its corner. It does not
// know what stands above it.
import { Button } from "@heroui/react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Fold } from "../../ui/Fold";
import { usd } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import "../keeper/catalyst-ui.css";
import "./dialogue-i18n/CatalystTexts";
import "./i18n/load";
import "./card.css";

export function Card({
  title,
  label,
  className,
  busy,
  onNo,
  children,
}: {
  title?: ReactNode;
  /** Its name for the reader: a card that asks is a region of its own, an answer is an article. */
  label?: string;
  className?: string;
  /** Its yes is on its way: there is no «no» to it any more. */
  busy?: boolean;
  onNo?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const Frame = label ? "section" : "article";
  return (
    <Frame className={`cat-ui cat-card${className ? ` ${className}` : ""}`} aria-label={label}>
      {title && <h4>{title}</h4>}
      {onNo && (
        <span className="tnote__top">
          <IconButton
            icon="close"
            label={t("chat.cancel")}
            placement="top"
            isDisabled={busy}
            onPress={onNo}
          />
        </span>
      )}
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

/** The end of a card that waits for a press: the round arrow. A press that may cost money names the sum. */
export function Choice({
  yes,
  cost = 0,
  busy,
  onYes,
}: {
  yes: string;
  /** Cents, at most. */
  cost?: number;
  busy: boolean;
  /** Without it the button sends the form it stands in. */
  onYes?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const type = onYes ? "button" : "submit";
  return (
    <div className="cat-choice">
      {cost > 0 ? (
        <Button size="sm" type={type} isDisabled={busy} onPress={onYes}>
          {t("dialogue.up_to", { act: yes, cost: usd(cost, i18n.language) })}
        </Button>
      ) : (
        <IconButton
          className="tnote__yes"
          icon="sendUp"
          label={yes}
          placement="top"
          type={type}
          isDisabled={busy}
          onPress={onYes}
        />
      )}
    </div>
  );
}
