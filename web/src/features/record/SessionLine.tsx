// One's own text that is not in the record yet: one line and one button in the grey line of the page, and over its
// versions. It is put away by «⋯» → «Убрать мой текст» (write/session.ts).
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { Reason } from "../../ui/Reason";
import { draftText } from "../write/drafts";
import { endText } from "../write/land";
import { type Act, sessionLine } from "../write/session";
import { copyText } from "./copyText";
import type { Typed } from "./typed";
import "./session.css";

export function SessionLine({
  typed: { key, draft, mark, waits, can, seen, name, server },
  onOpen,
  onOwn,
  onGo,
}: {
  typed: Typed;
  /** Opens the editor with the text, or the comparison. */
  onOpen: () => void;
  /** «Взять себе»; none: this is not the place, or the person has no crystal of their own. */
  onOwn?: () => void;
  /** The open editor sends its text itself. */
  onGo?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  if (!key || !waits) return null;
  const s = draft?.session;
  const { text, act, sign } = sessionLine(waits, s?.why, { seen, server });
  // one nobody answered has had its time to undo
  const go = () => void endText(qc, key, "press", { name }, !!s?.silent);
  const deeds: Record<Act, (() => void) | undefined> = {
    go: can ? (onGo ?? go) : undefined,
    open: can ? onOpen : undefined,
    signin: () => document.querySelector<HTMLInputElement>(".signin input")?.focus(),
    own: onOwn,
    copy: () => void copyText(draftText(mark ?? "").text, t("record.copied")),
  };
  const press = act && deeds[act.does];
  // a reason stands under its own mark, after the words: one mark is enough
  const why = waits === "refused" && !!s?.why;
  return (
    <span className="sessline" role={sign ? "alert" : undefined}>
      {sign && !why && <Icon name="alert" size={14} />}
      {why ? <Reason words={t(text, { why: s?.why })} /> : <span>{t(text)}</span>}
      {act && press && (
        <button type="button" className="smallbtn" onClick={press}>
          {t(act.word)}
        </button>
      )}
    </span>
  );
}
