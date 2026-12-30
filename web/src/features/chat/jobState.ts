import type { components } from "../../api/schema";
import { dayText, soonDay } from "../../ui/format";
import { clientName } from "./api";

export type DialogueJob = components["schemas"]["CatalystJob"];
export type RevisionOffer = components["schemas"]["RevisionOffer"];
type T = (key: string, o?: Record<string, unknown>) => string;

/** A report may omit the refused step. Never name the key offered in its place. */
export const modelLimit = (t: T, client?: string) =>
  client ? t("chat.limit", { name: clientName(client) }) : t("chat.errors.usage_limit");

/** The earliest reset belongs to the whole job. Only one distinct client can be named reliably. */
export function jobLimit(t: T, job: DialogueJob) {
  const refused = job.steps.filter((s) => s.reason === "provider_limit");
  const clients = new Set(refused.map((s) => s.connection.client));
  return modelLimit(t, clients.size === 1 ? [...clients][0] : undefined);
}

/** The state of a Catalyst job in words. A job in waiting_budget says what it waits for: the subscription, a
 *  retry of its own, or amemo's own runs of the day. «Ожидает бюджета» stays for the sum of a key only. */
export function stateText(
  t: T,
  state: string,
  wait?: { waiting?: string | null; switch?: string | null } | null,
) {
  if (state === "waiting_budget" && wait?.waiting) {
    if (wait.waiting === "retry") return t("dialogue.states.waiting_retry");
    return t(`dialogue.states.${waitKind(wait.switch)}`);
  }
  return t(`dialogue.states.${state}`);
}

/** Only these jobs have an answer. */
export const ANSWERED = ["completed", "partial"];
const TERMINAL = ["completed", "partial", "failed", "cancelled"];

/** Whether the job asks or waits for something of the person: only then ResourceDecision has anything to show. */
export function asks(job: DialogueJob) {
  if (job.state === "waiting_user") return true;
  // a job the service holds (its inputs or connections changed) can always be stopped
  if (!job.proposal && job.held && !TERMINAL.includes(job.state)) return true;
  // a queued job without the desktop app's session waits for the app: it says so, and it can be stopped
  if (job.state === "queued" && job.session === false) return true;
  // every wait can be stopped, also one for the sum of a key and one an older service left without a word
  return job.state === "waiting_budget";
}

const HELD: Record<string, string> = {
  connection_required: "blocked",
  settings_changed: "switch_key_changed",
  plan_changed: "switch_key_changed",
  selection_changed: "records",
  graph_changed: "records",
  finding_unavailable: "records",
  input_changed: "records",
  replan_limit: "records",
  // what it waited for is back, but a check that can spend on a key asks first
  ready: "ready",
  // a check does not show its steps: the answer of a paid one is lost
  unconfirmed_dispatch: "lost",
};

/** Why the service holds a job, in one sentence. */
export function heldText(t: T, code: string) {
  const word = HELD[code];
  if (word) return t(`dialogue.resource.${word}`);
  const text = t(`dialogue.codes.${code}`, { defaultValue: t("dialogue.resource.switch_key_changed") });
  // one sentence stands without its dot, as the other words of the card
  return text.replace(/^([^.]+)\.$/, "$1");
}

/** No key has a sum left: the words name where it is set. A search in the web has a ceiling of its own, agreed at
 *  its start. */
export const budgetText = (t: T, intent?: string) =>
  t(intent === "research" ? "dialogue.resource.switch_key_budget" : "dialogue.codes.key_budget");

/** What a wait is for, by its cause: amemo's runs, a sign-in, a client that does not answer, the sum of a key
 *  for the day, or the subscription's limit. */
export function waitKind(cause?: string | null) {
  if (cause === "key_budget") return "waiting_budget";
  if (cause === "runs_limit") return "waiting_runs";
  if (cause === "provider_refused") return "waiting_signin";
  if (cause === "provider_failed" || cause === "provider_timeout") return "waiting_client";
  return "waiting_subscription";
}

/** The same reset hour on a question and on a job, in both languages. */
export const limitTime = (at: Date, language: string) =>
  at.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** When the next try comes, as a person says it: «в 14:30», «завтра в 09:00», «25 декабря в 09:00». */
export function when(t: T, language: string, seconds: number, now = Date.now(), limit = false) {
  const at = new Date(seconds * 1000);
  const time = limit
    ? limitTime(at, language)
    : at.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(new Date(now))) / 86_400_000);
  if (days <= 0) return t("dialogue.resource.when_today", { time });
  if (days === 1) return t("dialogue.resource.when_tomorrow", { time });
  return t("dialogue.resource.when_date", {
    time,
    // A reset in the next few weeks is unambiguous even across New Year.
    date: limit && days < 30 ? soonDay(at, language) : dayText(at, language),
  });
}

/** A code a model or the service wrote (a finding's kind, status or action) in words of the screen. A code without
 *  a word is not shown (null); free text in the person's language, which the model may write instead, stays. */
export function codeWord(t: T, group: string, value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  const word = t(`dialogue.${group}.${v}`, { defaultValue: "" });
  if (word) return word;
  return /^[a-z][a-z0-9_-]*$/.test(v) ? null : v;
}

/** The person's message as a title: a leading command (/literature_review …) becomes its name. */
export function messageTitle(t: T, message: string): string {
  const m = /^\/([a-z][a-z0-9_]*)\s*([\s\S]*)$/.exec(message.trim());
  if (!m) return message;
  const name = t(`dialogue.job_kind.${m[1]}`, { defaultValue: "" });
  if (!name) return message;
  return m[2] ? `${name} · ${m[2]}` : name;
}
