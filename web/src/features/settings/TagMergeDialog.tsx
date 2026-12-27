// Confirm a tag merge (spec 2026-12-21-amemo-tag-management-design): the service named the tag that already has the
// typed name (409 tag_exists, target, with the records it changes and leaves); the person confirms exactly that
// target. One line of what happens, one warning.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { Window, WindowFoot } from "../../ui/Window";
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
    <Window
      title={t("tags.merge_title", { from, to: target })}
      role="alertdialog"
      describedBy="tagmerge-text"
      busy={busy}
      onOpenChange={(open) => !open && onCancel()}
    >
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
      <WindowFoot>
        {/* the safe choice takes the focus in a confirmation that cannot be undone */}
        <Button size="sm" variant="ghost" autoFocus onPress={onCancel} isDisabled={busy}>
          {t("crystals.cancel")}
        </Button>
        <Button size="sm" isPending={busy} onPress={onConfirm}>
          <Icon name="merge" />
          {t("tags.merge_do")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
