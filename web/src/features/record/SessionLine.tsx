// One's own text that is not in the record yet: one line and one button in the grey line of the page, and over its
// versions. It is put away by «⋯» → «Убрать мой текст» (write/session.ts).
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { sessionLine } from "../write/session";
import type { Typed } from "./typed";
import "./session.css";

export function SessionLine({
  typed: { key, draft, waits, can },
  onGo,
}: {
  typed: Typed;
  /** Opens the editor with the text, or the comparison. */
  onGo: () => void;
}) {
  const { t } = useTranslation();
  if (!key || !waits) return null;
  const why = draft?.session?.why;
  const { text, act, sign } = sessionLine(waits, why);
  return (
    <span className="sessline" role={sign ? "alert" : undefined}>
      {sign && <Icon name="alert" size={14} />}
      <span>{t(text, { why })}</span>
      {act && can && (
        <button type="button" className="smallbtn" onClick={onGo}>
          {t(act)}
        </button>
      )}
    </span>
  );
}
