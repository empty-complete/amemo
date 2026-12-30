// Times, numbers and outcomes of «Каталист» in words: one place for his pages, the status bar and the card in the panel.
import type { TFunction } from "i18next";
import { dayText, soonDay } from "../../ui/format";
import { reasonBase } from "../maintenance/api";
import { timeOf, untilReset } from "../statusbar/limits";
import type { Pass } from "./state";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const dayOf = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
/** A sentence of the service that goes on after another word: without its last full stop. */
export const bare = (words: string) => words.replace(/\.$/, "");
const small = (words: string) => words.charAt(0).toLocaleLowerCase() + words.slice(1);

/** «1,8 млн токенов», «84 тыс. токенов», «640 токенов». */
export function tokensText(t: TFunction, lang: string, count: number, partial = false): string {
  // Drop the remainder in whole tokens first. A lower bound of 999,600 must stay below a million.
  const unit = count < 1_000_000 ? 1_000 : count < 10_000_000 ? 100_000 : 1_000_000;
  const n = partial && count >= 1_000 ? count - (count % unit) : count;
  const text = (value: number, digits = 0) =>
    new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(value);
  // from here on it is no longer «1 000 тыс.»
  if (n >= 999_500) return t("keeper.tokens_m", { n: text(n / 1_000_000, n < 9_950_000 ? 1 : 0) });
  if (n >= 1_000) return t("keeper.tokens_k", { n: text(Math.round(n / 1_000)) });
  return t("keeper.tokens", { count: n });
}

/** A total in the log, on the bill or in the week summary. */
export function tokenTotal(t: TFunction, lang: string, count: number, partial: boolean): string {
  const tokens = tokensText(t, lang, count, partial);
  return partial ? t("keeper.from", { tokens }) : tokens;
}

/** A moment of these two days: «Только что», «Сегодня, 09:12», «Вчера, 21:40»; an older one has no such words. */
function latelyText(t: TFunction, at: string, now: number): string {
  const then = new Date(at);
  if (now - then.getTime() < 2 * MINUTE) return t("keeper.just_now");
  const time = timeOf(at);
  const today = dayOf(new Date(now));
  if (dayOf(then) === today) return t("keeper.today", { time });
  // half a day back from midnight is yesterday also when the clock is changed that night
  return dayOf(then) === dayOf(new Date(today - DAY / 2)) ? t("keeper.yesterday", { time }) : "";
}
const dateText = (lang: string, at: string) => `${dayText(at, lang)}, ${timeOf(at)}`;

/** When something happened: «Сегодня, 09:12», «25 декабря, 09:30». */
export const momentText = (t: TFunction, lang: string, at: string, now = Date.now()) =>
  latelyText(t, at, now) || dateText(lang, at);

/** «прочитано сегодня, 09:12». */
export const readText = (t: TFunction, lang: string, at: string, now = Date.now()) =>
  t("keeper.usage.read", { when: small(latelyText(t, at, now)) || dateText(lang, at) });

/** When a limit starts anew: «сброс через 40 м», «сброс через 2 ч», «сброс в среду», «сброс 3 января»; not known or
 * past — nothing. */
export function resetText(
  t: TFunction,
  lang: string,
  at: string | null | undefined,
  now = Date.now(),
): string {
  const left = at ? Date.parse(at) - now : 0;
  if (!at || !(left > 0)) return "";
  if (left < 90 * MINUTE) return t("statusbar.resets_in", { time: untilReset(t, at, now) });
  if (left < DAY) return t("statusbar.resets_in", { time: t("statusbar.h", { n: Math.round(left / HOUR) }) });
  const day = new Date(at);
  return t("keeper.reset", {
    day: left < 7 * DAY ? t(`statusbar.day_${day.getDay()}`) : soonDay(day, lang),
  });
}

/** The same moment after «до»: «18:00», «среды», «3 января». */
export function untilDay(t: TFunction, lang: string, at: string, now = Date.now()): string {
  const day = new Date(at);
  if (dayOf(day) === dayOf(new Date(now))) return timeOf(at);
  return day.getTime() - now < 7 * DAY ? t(`keeper.until.${day.getDay()}`) : soonDay(day, lang);
}

export const reasonText = (t: TFunction, code: string) => bare(t(`maintenance.reason.${reasonBase(code)}`));

/** What a person looks for first stands first. */
const GROUPS = ["linked", "merged", "typos", "tidied", "no_proof", "compared"] as const;

/** What a run brought: «4 новые связи, исправлено 5 опечаток»; nothing — "". */
export function brought(t: TFunction, pass: Pass): string {
  const said = GROUPS.flatMap((group) => {
    const n = pass.groups.find((g) => g.group === group)?.n ?? 0;
    return n > 0 ? [t(`keeper.log.${group}`, { count: n })] : [];
  });
  return said.map((words, i) => (i ? small(words) : words)).join(", ");
}

/** A model worked in it: some said how much they took, or some did not. */
const started = (pass: Pass) => !!pass.tokens || pass.partial;

/** The outcome of a run in one line: what it brought, else how it ended. */
export function outcome(t: TFunction, pass: Pass): string {
  const things = brought(t, pass);
  if (things) return things;
  if (pass.result === "stopped") return t("keeper.log.stopped");
  if (pass.result === "failed") return t(started(pass) ? "keeper.log.broke" : "keeper.log.none");
  return t("keeper.log.nothing");
}

/** The line under it: «Сегодня, 09:12 · 3 мин · 84 тыс. токенов». */
export function passLine(t: TFunction, lang: string, pass: Pass, now = Date.now()): string {
  const minutes = Math.round((Date.parse(pass.finished_at) - Date.parse(pass.started_at)) / MINUTE);
  const { tokens, partial } = pass;
  return [
    momentText(t, lang, pass.finished_at, now),
    minutes >= 1 && t("keeper.log.minutes", { n: minutes }),
    tokens && tokenTotal(t, lang, tokens, partial),
    !started(pass) && t("keeper.log.free"),
  ]
    .filter(Boolean)
    .join(" · ");
}
