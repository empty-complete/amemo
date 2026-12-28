import { i18n } from "../../app/i18n";
import { enqueue, notice, type Pending, say } from "./submitQueue";

/** Something done with a record at once: its line in the toasts takes it back («Отменить»), and the taking back can be
 * taken back as well («Отменено · Вернуть»). */
export interface Deed {
  ref: string;
  /** What was done, in words: «Связь убрана». */
  toast: string;
  run: () => Promise<void>;
  back: () => Promise<void>;
  /** It cannot be repeated as it was: the taking back only says that it is done. */
  once?: boolean;
  /** After it is done and after it is taken back: what to read again. */
  onDone?: () => void;
  /** A refusal in words of its own; without it the toast says why. */
  onFail?: Pending["onIssues"];
}

export function deed(d: Deed) {
  enqueue({
    label: d.toast,
    what: d.toast,
    kind: "",
    about: [d.ref],
    body: { proposals: [], links: [] },
    toast: d.toast,
    apply: d.run,
    revert: async () => {
      await d.back();
      if (d.once) notice(i18n.t("session.undone"));
      else say(d.ref, i18n.t("session.undone"), i18n.t("session.back"), () => deed(d));
    },
    onDone: () => d.onDone?.(),
    onIssues: d.onFail,
  });
}
