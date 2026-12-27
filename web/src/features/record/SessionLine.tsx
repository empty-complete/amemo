// One's own text that is not in the record yet: one line, one button, and ✕ that puts the text away (write/session.ts).
// On the page of the record and over its versions.
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { sessionLine, setAside } from "../write/session";
import { say } from "../write/submitQueue";
import type { Typed } from "./typed";
import "./session.css";

export function SessionLine({
  typed: { key, draft, mark, waits, can },
  recordRef,
  onGo,
}: {
  typed: Typed;
  recordRef: string;
  /** Opens the editor with the text, or the comparison. */
  onGo: () => void;
}) {
  const { t } = useTranslation();
  if (!key || !waits) return null;
  const why = draft?.session?.why;
  const { text, act, sign } = sessionLine(waits, why);
  const drop = () => {
    const back = setAside(key, mark, "removed");
    if (back) say(recordRef, t("session.removed"), t("session.back"), back);
  };
  return (
    <p className="sessline" role={sign ? "alert" : undefined}>
      {sign && <Icon name="alert" />}
      <span>{t(text, { why })}</span>
      {act && can && (
        <button type="button" className="linkbtn" onClick={onGo}>
          {t(act)}
        </button>
      )}
      {waits !== "saving" && <IconButton icon="cross" label={t("session.drop")} onPress={drop} />}
    </p>
  );
}
