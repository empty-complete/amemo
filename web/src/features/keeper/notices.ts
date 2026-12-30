// The answers to what Catalyst says beside the talk, and the words of it: the same for the panel, «Расходы» and
// «Договорились». The list itself is read in api.ts.
import type { TFunction } from "i18next";
import { useState } from "react";
import { modelTitle } from "../../ui/format";
import { type Notice, useNotices, type Word } from "./api";
import { useDeed } from "./deed";
import "./i18n/load";

export type Answered = { notice: Notice; word: Exclude<Word, "seen" | "back"> };

/** The answers given in one place: what was answered stays there with the way back, until the place is left. */
export function useAnswers() {
  const { query, answer } = useNotices();
  const { faultOf, run } = useDeed();
  const [said, setSaid] = useState<Answered[]>([]);
  const without = (id: string) => setSaid((all) => all.filter((one) => one.notice.id !== id));
  const open = query.data?.open;
  return {
    /** What still waits for an answer; one that is on its way has it already. */
    open: open && !said.some((one) => one.notice.id === open.id) ? open : null,
    said,
    faultOf,
    say: async (notice: Notice, word: Answered["word"]) => {
      setSaid((all) => [...all, { notice, word }]);
      // an answer that did not arrive gives the question back
      if (!(await run(notice.id, () => answer.mutateAsync({ id: notice.id, word })))) without(notice.id);
    },
    back: async ({ id }: Notice) => {
      if (await run(id, () => answer.mutateAsync({ id, word: "back" }))) without(id);
    },
    /** The answered one is passed by: it does not come again. */
    pass: without,
    seen: (id: string) => answer.mutate({ id, word: "seen" }),
  };
}

/** «claude-code:claude-sonnet-5» → «Sonnet 5». */
const modelOf = (spec: string) => modelTitle(spec.slice(spec.indexOf(":") + 1));

/** The rows of «Работа в фоне» a new default has switched on, by the names they have there. */
const SWITCHED = { catalyst_verifies: "compare", auto_merge: "merges" } as const;

export type Said = { ask: string; why?: string; done: string };

/** The words of a notice: the question, why he asks, and what is so after «Да» — the same sentence stands in
 * «Договорились». now — the model he works with. */
export function noticeText(t: TFunction, { kind, data: d, from, to }: Notice, now?: string): Said {
  const say = (key: string, values?: Record<string, unknown>) => t(`keeper.notice.${key}`, values);
  if (kind === "defaults") {
    const on = (["catalyst_verifies", "auto_merge"] as const)
      .filter((key) => to[key] && !from[key])
      .map((key) => t(`keeper.background.${SWITCHED[key]}`))
      .join("\n");
    const spends = to.when === "day" && !!to.week_share;
    // an update may have brought only the switches: then nothing is said of a day and of a share
    if (!spends) return { ask: say("defaults.also"), why: on, done: say("defaults.kept") };
    const share = say("defaults.why", { n: to.week_share });
    return { ask: say("defaults.ask"), why: on ? `${share}\n${on}` : share, done: say("defaults.kept") };
  }
  if (kind === "cards") {
    const model = modelOf(to.cards_model ?? "");
    return {
      ask: say("cards.ask", { model }),
      why: now ? say("cards.why", { now }) : say("cards.why_bare"),
      done: say("cards.done", { model }),
    };
  }
  if (kind === "limit")
    return {
      ask: say("limit.ask"),
      why: say("limit.why"),
      done: say(to.when === "week" ? "limit.done_week" : "limit.done_day"),
    };
  return {
    ask: say(`${kind}.ask`),
    why: say(`${kind}.why`, d),
    done: say(`${kind}.done`, { n: to.verify_budget }),
  };
}

/** What stands after «Нет» or «Как раньше». */
export const refusedText = (t: TFunction, { kind, to }: Notice) =>
  kind !== "defaults"
    ? t("keeper.notice.month")
    : t(to.when === "day" && to.week_share ? "keeper.notice.defaults.back" : "keeper.notice.again");
