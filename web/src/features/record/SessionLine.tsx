// One's own text that is not in the record yet: one line, one button, and ✕ that puts the text away (write/session.ts).
// On the page of the record and over its versions.
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { useCopy } from "../../ui/useCopy";
import { draftText } from "../write/drafts";
import { endText } from "../write/land";
import { type Act, sessionLine, setAside } from "../write/session";
import { say } from "../write/submitQueue";
import type { Typed } from "./typed";
import "./session.css";

export function SessionLine({
  typed: { key, draft, mark, waits, can, seen, name, server },
  recordRef,
  onOpen,
  onOwn,
  onGo,
}: {
  typed: Typed;
  recordRef: string;
  /** Opens the editor with the text, or the comparison. */
  onOpen: () => void;
  /** «Взять себе»; none: this is not the place, or the person has no crystal of their own. */
  onOwn?: () => void;
  /** The open editor sends its text itself. */
  onGo?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { copy, message } = useCopy(t("record.copy_failed"));
  if (!key || !waits) return null;
  const s = draft?.session;
  const { text, act, sign, drop } = sessionLine(waits, s?.why, { seen, server });
  // one nobody answered has had its time to undo
  const go = () => void endText(qc, key, "press", { name }, !!s?.silent);
  const deeds: Record<Act, (() => void) | undefined> = {
    go: can ? (onGo ?? go) : undefined,
    open: can ? onOpen : undefined,
    signin: () => document.querySelector<HTMLInputElement>(".signin input")?.focus(),
    own: onOwn,
    copy: () => void copy(draftText(mark ?? "").text, t("record.copied")),
  };
  const press = act && deeds[act.does];
  const away = () => {
    const back = setAside(key, mark, "removed");
    if (back) say(recordRef, t("session.removed"), t("session.back"), back);
  };
  return (
    <p className="sessline" role={sign ? "alert" : undefined}>
      {sign && <Icon name="alert" />}
      <span>{t(text, { why: s?.why })}</span>
      {act && press && (
        <button type="button" className="linkbtn" onClick={press}>
          {t(act.word)}
        </button>
      )}
      {drop && <IconButton icon="cross" label={t("session.drop")} onPress={away} />}
      <span role="status">{message}</span>
    </p>
  );
}
