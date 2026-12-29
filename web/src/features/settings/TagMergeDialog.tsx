// A choice of another tag, or the exact target returned by the service after a name collision.
import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { Select } from "../../ui/Select";
import { SelectFind } from "../../ui/SelectFind";
import { Window, WindowFoot } from "../../ui/Window";
import "../crystals/crystals.css";

export function TagMergeDialog({
  from,
  choices,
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
  change?: number;
  stay?: number;
  choices: string[];
  /** The tag the service named: its exact spelling goes back with merge true. */
  target?: string;
  busy: boolean;
  failure: string;
  onCancel: () => void;
  onConfirm: (tag: string) => void;
}) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState("");
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!target || busy) return;
    const frame = requestAnimationFrame(() => cancel.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [target, busy]);
  const into = target ?? (choices.includes(choice) ? choice : "");
  return (
    <Window
      title={t("tags.merge_title", { from })}
      role="alertdialog"
      describedBy={target ? "tagmerge-text tagmerge-warn" : "tagmerge-warn"}
      busy={busy}
      onOpenChange={(open) => !open && onCancel()}
    >
      {target ? (
        <p id="tagmerge-text" className="crymerge__text">
          {t("tags.merge_text", { from, to: target, count: change })}
          {!!stay && ` ${t("tags.merge_stay", { from, count: stay })}`}
        </p>
      ) : (
        <Select
          label={t("tags.merge_with")}
          value={into}
          onChange={setChoice}
          disabled={busy}
          around={(list) => <SelectFind label={t("tags.search")}>{list}</SelectFind>}
        >
          <option value="" disabled>
            {t("tags.merge_with")}
          </option>
          {choices.map((tag) => (
            <option key={tag} value={tag}>
              #{tag}
            </option>
          ))}
        </Select>
      )}
      <p id="tagmerge-warn" className="crymerge__warn">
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
        <Button size="sm" variant="ghost" ref={cancel} onPress={onCancel} isDisabled={busy}>
          {t("crystals.cancel")}
        </Button>
        <Button
          size="sm"
          variant="danger"
          isDisabled={!into}
          isPending={busy}
          onPress={() => onConfirm(into)}
        >
          {t("tags.merge_do")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
