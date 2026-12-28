// The rows of «⋯» about a typed text that is not in its record (FINAL 11.2). One that may not be written any more can
// be taken from here too.
import type { TFunction } from "i18next";
import type { MenuRow } from "../../ui/StepMenu";

export interface TextRows {
  /** It may not go where it was typed. */
  lost: boolean;
  /** It waits, and does not go by itself. */
  drops: boolean;
  copy: () => void;
  download: () => void;
  discard: () => void;
}

export function textRows(t: TFunction, { lost, drops, copy, download, discard }: TextRows): MenuRow[] {
  const taken = [
    { id: "copy_text", label: t("session.copy_text"), run: copy },
    { id: "file", label: t("session.file"), run: download },
  ];
  const drop = { id: "drop", label: t("session.drop"), run: discard };
  return [...(lost ? taken : []), ...(lost || drops ? [drop] : [])];
}
