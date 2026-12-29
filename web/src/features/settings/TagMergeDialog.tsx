// A choice of another tag, or the exact target returned by the service after a name collision.
import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sign } from "../../ui/InfoTip";
import { Select } from "../../ui/Select";
import { SelectFind } from "../../ui/SelectFind";
import { Window, WindowFoot } from "../../ui/Window";
import { Guard, useLoss } from "../connections/Guard";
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
  // A collision during Rename takes the person back to the same draft. A menu choice would be lost.
  const loss = useLoss(!!choice, onCancel);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!target || busy || loss.asking) return;
    const frame = requestAnimationFrame(() => cancel.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [target, busy, loss.asking]);
  const into = target ?? (choices.includes(choice) ? choice : "");
  return (
    <Window
      title={t("tags.merge_title", { from })}
      role="alertdialog"
      describedBy={target ? "tagmerge-text tagmerge-warn" : "tagmerge-warn"}
      busy={busy}
      onOpenChange={(open) => !open && loss.close()}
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
          disabled={busy || loss.asking}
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
        <Sign tone="warning" />
        <span>{t("tags.merge_warn")}</span>
      </p>
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <WindowFoot>
        {loss.asking ? (
          <Guard text={t("apps.own.lose_choice")} back={loss.back} onClose={onCancel} />
        ) : (
          <>
            <Button size="sm" variant="ghost" ref={cancel} onPress={loss.close} isDisabled={busy}>
              {t("crystals.cancel")}
            </Button>
            <Button
              size="sm"
              variant={target ? "danger" : "primary"}
              isDisabled={!into}
              isPending={busy}
              onPress={() => onConfirm(into)}
            >
              {t(target ? "tags.merge_do" : "crystals.save")}
            </Button>
          </>
        )}
      </WindowFoot>
    </Window>
  );
}
