// What is said of writing with somebody (FINAL 21): one state at a time, in the words of the grey line of the record.
// It is drawn there and in the bar at the title (record/StateLine.tsx), and nowhere else.
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Said } from "../record/StateLine";
import type { Ended } from "./collab";
import { type LiveLine, liveLine } from "./state";
import { useLive } from "./stream";
import type { Together } from "./Together";
import "./i18n/load";

const SAVED_FOR = 5000; // ms: «Записано: Борис, 14:32» stands this long

/** The reasons that are explained under the mark; of any other one the words say enough. */
const WHY: Record<string, string> = {
  full: "live.why.full",
  other_tab: "live.why.other_tab",
  private: "live.why.private",
  too_long: "live.why.too_long",
  too_large: "live.why.too_long",
  id: "live.why.id",
};

const whyOf = (t: TFunction, code: string) => {
  const key = WHY[code];
  return key ? t(key) : undefined;
};

/** The sentence of who edits. */
export function words(line: LiveLine, t: TFunction): string {
  switch (line.key) {
    case "you_there":
      return t("live.you_there", { name: line.name });
    case "one":
      return t("live.one", { a: line.a });
    case "too":
      return t("live.too", { name: line.a });
    case "few":
      return t("live.few", { names: line.names });
    case "many":
      return t("live.many", { a: line.a, count: line.count });
  }
}

/** Who edits a cloud record now: «Анна правит», in the open editor «Анна тоже правит». crystal names another place:
 * the cloud record an own version is paired with. */
export function useEditedBy(
  crystal: string | undefined,
  record: string,
  editing: boolean,
  place?: string,
): string | null {
  const { t } = useTranslation();
  const live = useLive(crystal);
  if (!live?.live) return null;
  const people = live.editing[record.replace(/^(atm|ent):/, "")];
  const line = liveLine(people, live.you?.uid, editing, t("live.someone"));
  if (!line || !place) return line && words(line, t);
  if (line.key === "you_there") return null;
  return t("live.in_crystal", { name: line.key === "few" ? line.names : line.a, crystal: place });
}

/** «Нет сети (i)»: the same words alone, with somebody, while one writes and after «Готово». */
export const offlineSaid = (t: TFunction): Said => ({
  words: t("session.offline"),
  why: t("session.offline_why"),
});

/** What the shared text, or the way into it, says now. alone: why the text goes on without its room. */
export function useSharedSaid(together: Together, alone: Ended | null): Said | null {
  const { t, i18n } = useTranslation();
  const { shared, question, refused, unsaved, waiting, asked, agreed, apart } = together;
  const savedAt = shared?.saved?.at ?? 0;
  const [, setNow] = useState(0);
  useEffect(() => {
    if (!savedAt) return;
    const timer = setTimeout(() => setNow(Date.now()), SAVED_FOR);
    return () => clearTimeout(timer);
  }, [savedAt]);
  // on its way back into its room, or into the ordinary editor
  if (unsaved && !shared) return null;
  // it goes on as an ordinary text in this very step (RecordEditor)
  if (shared?.ended) return null;
  if (question) {
    const [name] = question;
    return {
      words:
        question.length > 1 ? t("live.ask_many", { names: question.join(", ") }) : t("live.ask", { name }),
      presses: [
        { word: t("live.yes"), run: () => together.answer(true) },
        { word: t("live.no"), run: () => together.answer(false) },
      ],
    };
  }
  if (shared && together.showing) {
    if (refused) return { words: t("live.not_in"), why: whyOf(t, refused) };
    if (shared.state === "offline") return offlineSaid(t);
    const { saved, news, variants } = shared;
    if (saved && Date.now() - saved.at < SAVED_FOR) {
      const time = { hour: "2-digit", minute: "2-digit" } as const;
      const at = new Date(saved.at).toLocaleTimeString(i18n.language, time);
      return { words: t("live.saved", { name: saved.by || t("live.someone"), time: at }) };
    }
    if (news === "rebuilt") return { words: t("live.rebuilt") };
    if (news) return { words: t("live.new_edit", { name: news.name?.trim() || t("live.someone") }) };
    if (variants > 0) return { words: t("live.variants", { count: variants }) };
    const people = shared.people.filter((p) => p.n !== shared.you);
    const names = [...new Set(people.map((p) => p.name?.trim() || t("live.someone")))];
    return names.length ? { words: t("live.with", { names: names.join(", ") }) } : null;
  }
  if (agreed) return { words: t("live.agreed", { name: agreed }) };
  if (waiting) return { words: asked ? t("live.waiting", { name: asked }) : t("live.waiting_any") };
  if (apart) return { words: t("live.apart", { name: apart }) };
  const why = together.failed ?? alone;
  if (!why) return null;
  if (why === "offline") return offlineSaid(t);
  if (why === "nobody" && asked) return { words: t("live.gone", { name: asked }) };
  return { words: t("live.alone"), why: whyOf(t, why) };
}
