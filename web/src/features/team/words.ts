// Words of team crystals that several screens share: the role, the state of the exchange and its next step.
import type { TFunction } from "i18next";
import { ApiError } from "../../api/errors";
import { russian } from "../../api/issues";
import { i18n } from "../../app/i18n";
import { dayText, soonDay } from "../../ui/format";
import type { LinkState, Remote } from "./state";

type T = TFunction | ((key: string, o?: Record<string, unknown>) => string);

export function roleName(t: T, role: string | null | undefined): string {
  return role ? (t as TFunction)(`team.roles.${role}`) : "—";
}

/** English puts the day first here: “since 1 December”. */
const dayLang = (lang: string) => (lang.startsWith("en") ? "en-GB" : lang);
/** The day a member came or left: the year only when it is not this one. */
export const dayWords = (at: string, lang: string) => dayText(at, dayLang(lang));
/** The last day of an invitation: it lives for a month at most, so without the year. */
export const endWords = (at: string, lang: string) => soonDay(new Date(at), dayLang(lang));

/** The reason already known before another attempt to sign in. */
export const loginHint = (t: TFunction, key: Remote["key"]) =>
  key === "restored" ? t("team.restored") : key === "closed" ? t("team.access_closed") : undefined;

/** The sentence of a state. */
export function stateText(t: T, state: LinkState): string {
  return (t as TFunction)(`team.state.${state}`);
}

/** What the person can do in a state (one or two sentences), or nothing. The text of the server is not among them: it
 * stands behind «Подробнее» (rawOf). */
export function nextStep(t: T, state: LinkState, r: Remote): string[] {
  const tt = t as TFunction;
  switch (state) {
    case "partial": {
      const out: string[] = [];
      if (r.parked > 0) out.push(tt("team.do.parked", { count: r.parked }), tt("team.do.parked_retry"));
      if (r.lost > 0) out.push(tt("team.do.lost", { count: r.lost }));
      return out;
    }
    case "revoked":
      return [tt("team.do.revoked")];
    case "other_server":
    case "history_changed":
      return [tt("team.do.reconnect")];
    case "format_newer":
      return [tt("team.do.format_newer")];
    case "conflict":
      return [tt("team.do.conflict")];
    case "detached":
      return [tt("team.do.detached")];
    case "ontology_changed":
      return [tt("team.do.ontology_changed")];
    default:
      return [];
  }
}

/** What the server or the exchange wrote itself about a state, for «Подробнее»: an answer with an error, documents set
 * aside. */
export function rawOf(state: LinkState, r: Remote): string {
  if (state === "conflict") return r.error ?? "";
  return state === "partial" ? r.parked_reasons.map((p) => p.reason).join("\n") : "";
}

/** The text is in the language of the screen. */
export const readable = (text: string) => !i18n.language.startsWith("ru") || russian(text);

const TEAM_CODES = [
  "needs_connection",
  "access_revoked",
  "forbidden",
  "last_admin",
  "crystal_taken",
  "owner",
  "used",
  "barred",
];

/** The error of a team action in plain words when the service named its case; otherwise "". */
export function teamError(e: unknown, t: T): string {
  if (!(e instanceof ApiError) || !e.code || !TEAM_CODES.includes(e.code)) return "";
  const tt = t as TFunction;
  if (e.code === "owner") return tt("team.section.owner_first");
  if (e.code === "barred") return e.title; // «Этот номер здесь отклонён», the common words of the code
  return e.code === "last_admin" ? tt("team.section.last_admin") : tt(`team.error.${e.code}`);
}

/** What the invitation gives, before joining and on the crystal's page. */
export const accessKey = (role: string) =>
  role === "reader" ? "team.read_only" : role === "admin" ? "team.read_admin" : "team.read_write";
