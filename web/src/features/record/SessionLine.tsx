// One's own text that is not in the record yet: one line and one button in the grey line of the page, and over its
// versions. It is put away by «⋯» → «Убрать мой текст» (write/session.ts).
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { draftText, NEW } from "../write/drafts";
import { endText } from "../write/land";
import { type Act, lostWords, sessionLine, type Waits } from "../write/session";
import { copyText } from "./copyText";
import { type Said, StateLine } from "./StateLine";
import type { Typed } from "./typed";

export interface TextDeeds {
  /** Opens the editor with the text. */
  onOpen: () => void;
  /** «Объединить…». */
  onJoin?: () => void;
  /** «Сохранить у себя», where it stands in the line. */
  onOwn?: () => void;
  /** The deed of a text that may not be written any more stands at the title (Tools.tsx), and not here. */
  atTitle?: boolean;
}

/** The words of a text that waits. mine: the person has put another text in its place, or nobody knows who did. */
export function useTextWords() {
  const { t } = useTranslation();
  return (waits: Waits, { key, name, seen, server, since, mine, lost }: Typed, why?: string): Said => {
    const { text, sign, why: hint } = sessionLine(waits, why, { seen, server });
    let words = text;
    // nobody has seen a new record yet; of a stored one only what was typed over it is hidden
    if (waits === "held" && key?.startsWith(NEW)) words = "session.held_new";
    if (waits === "changed" && mine) words = "session.mine";
    else if (waits === "changed" && since.length)
      words = since.length > 1 ? "session.changed_many" : "session.changed_by";
    return {
      words: t(words, { why, who: since.join(", ") }),
      warn: sign,
      why: waits === "closed" ? lostWords(lost ?? "closed", name) : hint && t(hint),
    };
  };
}

/** The state of the text on its page, with the press that ends it; null: nothing needs a word. */
export function useTextSaid(typed: Typed, deeds: TextDeeds): Said | null {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const said = useTextWords();
  const { onOpen, onJoin, onOwn, atTitle } = deeds;
  const { key, draft, mark, waits, can, seen, name, server } = typed;
  if (!key || !waits) return null;
  const s = draft?.session;
  const { act } = sessionLine(waits, s?.why, { seen, server });
  const runs: Record<Act, (() => void) | undefined> = {
    // one nobody answered has had its time to undo
    go: can ? () => void endText(qc, key, "press", { name }, !!s?.silent) : undefined,
    open: can ? onOpen : undefined,
    join: can ? onJoin : undefined,
    signin: () => document.querySelector<HTMLInputElement>(".signin input")?.focus(),
    own: onOwn,
    copy: () => void copyText(draftText(mark ?? "").text, t("record.copied")),
  };
  const run = act && !(atTitle && waits === "closed") ? runs[act.does] : undefined;
  return { ...said(waits, typed, s?.why), presses: act && run ? [{ word: t(act.word), run }] : undefined };
}

export function SessionLine({ typed, ...deeds }: { typed: Typed } & TextDeeds) {
  const said = useTextSaid(typed, deeds);
  return said && <StateLine said={said} />;
}
