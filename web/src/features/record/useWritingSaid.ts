// The one line of a record while somebody writes in it (FINAL 21): of all that may be said of the text, of the network
// and of those who write there too, what stands under the title now. The newest wins; that one may write here no more
// stays until it is dealt with. «Готово» is the one button then: only a question and «Писать вместе» have a press.
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { Ended } from "../live/collab";
import { offlineSaid, useSharedSaid } from "../live/said";
import type { Together } from "../live/Together";
import type { Draft } from "../write/proposal";
import type { NotWritten } from "../write/RecordEditor";
import { lostWords, type Waits } from "../write/session";
import { useTextWords } from "./SessionLine";
import type { Said } from "./StateLine";
import type { Typed } from "./typed";

/** What was said of the text when its editor opened. */
export interface Stood {
  waits: Waits;
  why?: string;
}
/** The states that stand on in writing: the rest is told anew by what is so now. */
const STANDS: Waits[] = ["failed", "typed", "held", "refused"];

/** What stands on of a text that is opened. A reason that stands at its field there is not said twice. */
export function stoodOf(waits: Waits | null | undefined, draft: Draft | null): Stood | null {
  if (!waits || !STANDS.includes(waits)) return null;
  const { why, issues } = draft?.session ?? {};
  return { waits, why: issues || draft?.deviation ? undefined : why };
}

/** One may write there no more, or this browser has no place for the text: over everything else. */
export function firstSaid(t: TFunction, { lost, name, waits }: Typed, full = false): Said | null {
  if (lost) return { words: t("session.closed"), why: lostWords(lost, name), warn: true };
  return full || waits === "full" ? { words: t("session.full"), warn: true } : null;
}

export interface WritingNow {
  typed: Typed;
  together: Together;
  /** Why the text goes on without its room. */
  alone: Ended | null;
  /** «Готово» of a shared text did not write it. */
  notWritten: NotWritten | null;
  stood: Stood | null;
  /** Another has written the record since the text was begun, and its end does not join it by itself. */
  moved: boolean;
  /** Nothing goes out before the network is back. */
  offline: boolean;
  /** «Анна тоже правит». */
  who: string | null;
}

export function useWritingSaid(now: WritingNow): Said | null {
  const { typed, together, alone, notWritten, stood, moved, offline, who } = now;
  const { t } = useTranslation();
  const words = useTextWords();
  const shared = useSharedSaid(together, alone);
  const first = firstSaid(t, typed, notWritten === "full");
  if (first) return first;
  if (together.question && shared) return shared;
  if (notWritten) {
    const why = notWritten === "old_server" ? t("error.code.card_home_old") : undefined;
    return { words: t("session.failed"), why, warn: true };
  }
  if (together.showing && shared) return shared;
  if (offline) return offlineSaid(t);
  if (shared) return shared;
  const text = moved
    ? words("changed", typed)
    : stood && { ...words(stood.waits, typed, stood.why), stands: true };
  if (text?.warn || !who) return text;
  const { ask } = together;
  return { words: who, presses: ask ? [{ word: t("live.together"), run: ask }] : undefined };
}
