// Words of the versions screens: names of lines and dots («Моя 5», «Лаборатория 7», never a bare number), who and
// when, and the sentence of a refused action by its code.
import type { TFunction } from "i18next";
import { ApiError, errorText } from "../../api/errors";
import type { VersionLine, VersionNode, VersionPerson } from "../../api/queries/versions";
import { i18n } from "../../app/i18n";
import { agentName, writerTitle } from "../../ui/format";

type T = TFunction | ((key: string, o?: Record<string, unknown>) => string);
const tt = (t: T) => t as TFunction;

/** The name of a line: «Моя», the crystal's name, or the author of a branch. */
export function lineName(t: T, line: VersionLine | undefined): string {
  if (!line) return "";
  if (line.kind === "own") return tt(t)("versions.line.mine");
  if (line.kind === "branch") {
    if (line.other_device) return tt(t)("versions.line.mine_device");
    return tt(t)("versions.line.branch", { who: personName(t, line.who) });
  }
  return line.crystal?.name ?? "";
}

export function nodeName(t: T, node: VersionNode, line: VersionLine | undefined): string {
  return tt(t)("versions.node_name", { line: lineName(t, line), n: node.n });
}

/** A program with no known person: its model (Opus 5.6 XHigh), else the program's own name. */
const programName = (who: VersionPerson) =>
  writerTitle(who.agent, who.observed_model, who.effort) || agentName(who.agent, i18n.language);

/** A person in the nominative; several people — «другие участники»; a program with no person — the program; «вы»
 * only when neither a name nor a program is known (the reader's own text). */
export function personName(t: T, who: VersionPerson | null | undefined): string {
  if (!who) return "";
  if (who.others) return tt(t)("versions.line.others");
  if (who.name) return who.name;
  return who.agent ? programName(who) : tt(t)("versions.you");
}

/** The author in plain words (aria, tooltips): «Анна, Opus 5.6 XHigh» when an agent wrote for the person. */
export function personSpoken(t: T, who: VersionPerson | null | undefined, lang: string): string {
  const name = personName(t, who);
  // a program without a person is already named by its model: not twice
  if (!who?.agent || who.others || !who.name) return name;
  return who.observed_model ? `${name}, ${writerTitle(who.agent, who.observed_model, who.effort)}` : name;
}

/** A short date: «21 дек.», with the year only when it is not this year; with time «21 дек., 14:02». */
export function shortDate(at: string | null | undefined, lang: string, withTime = false): string {
  if (!at) return "";
  const d = new Date(at);
  const en = lang.startsWith("en");
  return new Intl.DateTimeFormat(en ? "en" : "ru", {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(d);
}

const CODES = new Set([
  "version_moved",
  "digest_mismatch",
  "needs_connection",
  "old_server",
  "reader_cannot_send",
  "send_refused",
  "send_unknown",
  "own_retired",
  "nothing_new",
  "template_check",
  "choice_missing",
  "stamp_stale",
  "cloud_target",
  "copy_kind_missing",
  "copy_file_missing",
  "person_required",
  "not_ready",
]);

/** A refused action in the words of the screens: the line of its code, a lost connection, or one short line.
 * The text the service wrote (English, for agents and logs) is never shown here. */
export function versionError(e: unknown, t: T): string {
  if (!(e instanceof ApiError) || e.status === 0) return errorText(e, tt(t)("region.offline"));
  if (e.code && CODES.has(e.code)) return tt(t)(`versions.error.${e.code}`);
  if (e.code && i18n.exists(`error.code.${e.code}`)) return tt(t)(`error.code.${e.code}`);
  return tt(t)("versions.error.failed");
}

export const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : undefined);
