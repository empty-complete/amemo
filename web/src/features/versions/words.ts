// Words of the versions screens: what a row says of a version, who and when, and the sentence of a refused action by
// its code.
import type { TFunction } from "i18next";
import { ApiError, errorText } from "../../api/errors";
import type { VersionGraph, VersionLine, VersionNode, VersionPerson } from "../../api/queries/versions";
import { i18n } from "../../app/i18n";
import { agentName, dayText, isCatalyst, writerTitle } from "../../ui/format";
import { WRONG } from "../record/need";
import { ownLine } from "./tree";

type T = TFunction | ((key: string, o?: Record<string, unknown>) => string);
const tt = (t: T) => t as TFunction;

/** Whose text is joined with mine: the crystal's, that of another device of mine, or its author's. */
export function lineName(t: T, line: VersionLine | undefined): string {
  if (line?.kind !== "branch") return line?.crystal?.name ?? "";
  return line.other_device ? tt(t)("versions.device") : personName(t, line.who);
}

/** Where a version of another line lies: «Стройка», «другое устройство», «Стройка, данные от 12 дек.». */
function placeWord(t: T, line: VersionLine, lang: string): string {
  const place = line.other_device ? tt(t)("versions.device") : (line.crystal?.name ?? "");
  const old = line.connection && !["online", "server"].includes(line.connection) && line.synced_at;
  return old ? tt(t)("versions.as_of", { place, date: shortDate(line.synced_at, lang) }) : place;
}

const same = (a: VersionPerson, b: VersionPerson) => (a.uid && b.uid ? a.uid === b.uid : a.name === b.name);

/** How a version came about. A name stands after it only when it is not the one of the row. */
function eventWord(t: T, { event, who }: VersionNode, lang: string): string {
  if (!event) return "";
  if (event.kind === "restored" && event.from)
    return tt(t)("versions.event.restored_to", { date: shortDate(event.from.at, lang) });
  const word = tt(t)(`versions.event.${event.kind}`);
  const by = event.who && !same(event.who, who) ? personName(t, event.who) : "";
  return by ? tt(t)("versions.event.by", { word, who: by }) : word;
}

/** The one word of a row after its code (FINAL 6.2), when there is something to say. warn: it needs the person;
 * kind: what a version says that changed the kind alone (useRowWord.ts). */
export function rowWord(
  t: T,
  lang: string,
  graph: VersionGraph,
  ref: string,
  node: VersionNode,
  kind = "",
): { text: string; warn?: boolean } | null {
  if (node.sign && WRONG.has(node.sign.state)) return { text: tt(t)("page.signature"), warn: true };
  if (node.proposal) return { text: tt(t)("versions.proposes"), warn: true };
  if (node.event?.kind === "declined") return { text: tt(t)("versions.event.declined") };
  const line = graph.versions.find((l) => l.id === node.line);
  const other = line && line.id !== ownLine(graph, ref)?.id;
  const text = (other && placeWord(t, line, lang)) || eventWord(t, node, lang) || kind || didWords(t, node);
  return text ? { text } : null;
}

/** A program with no known person: its model (Opus 5.6 XHigh), else the program's own name; Catalyst is Catalyst. */
const programName = (who: VersionPerson) =>
  (!isCatalyst(who.agent) && writerTitle(who.agent, who.observed_model, who.effort)) ||
  agentName(who.agent, i18n.language);

/** A person in the nominative; several people — «другие участники»; a program with no person — the program; «вы»
 * only when neither a name nor a program is known (the reader's own text). */
export function personName(t: T, who: VersionPerson | null | undefined): string {
  if (!who) return "";
  if (who.others) return tt(t)("versions.others");
  if (who.name) return who.name;
  return who.agent ? programName(who) : tt(t)("versions.you");
}

/** What Catalyst did in his version of a note: «Связь, теги». */
function didWords(t: T, { did }: VersionNode): string {
  const words = (did ?? []).map((act) => tt(t)(`versions.did.${act}`)).join(", ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A short date: «21 дек.», with the year only when it is not this year; with time «21 дек., 14:02». */
export function shortDate(at: string | null | undefined, lang: string, withTime = false): string {
  if (!at) return "";
  const locale = lang.startsWith("en") ? (withTime ? "en-GB" : "en") : "ru";
  const day = dayText(at, locale, { month: "short" });
  return withTime ? `${day}, ${new Date(at).toTimeString().slice(0, 5)}` : day;
}

const CODES = new Set([
  "version_moved",
  "digest_mismatch",
  "needs_connection",
  "old_server",
  "reader_cannot_send",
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
  "review_closed",
  "review_stale",
  "review_claimed",
  "private_mark",
  "version_there",
  "places_open",
  "base_lost",
]);
/** Codes the service may send under another name: the text is the same. */
const ALIAS: Record<string, string> = { merge_invalid: "template_check", merge_places: "choice_missing" };
/** send_refused tells its cause in `reason`; only known causes get their line, the rest «the server did not take». */
const SEND_REASONS = new Set([
  "nothing_new",
  "private_mark",
  "personal_file",
  "private_record",
  "person_record",
]);

/** A refused action in the words of the screens: the line of its code, a lost connection, or one short line.
 * The text the service wrote (English, for agents and logs) is never shown here. */
export function versionError(e: unknown, t: T): string {
  if (!(e instanceof ApiError) || e.status === 0) return errorText(e, tt(t)("region.offline"));
  if (e.code === "send_refused") {
    const reason = typeof e.extra.reason === "string" ? e.extra.reason : "";
    return tt(t)(SEND_REASONS.has(reason) ? `versions.error.send.${reason}` : "versions.error.send.other");
  }
  const code = e.code ? (ALIAS[e.code] ?? e.code) : undefined;
  if (code && CODES.has(code)) return tt(t)(`versions.error.${code}`);
  // the title is the words of the code; for forbidden it also tells a role from «only the owner»
  if (e.code && i18n.exists(`error.code.${e.code}`)) return e.title;
  return tt(t)("versions.error.failed");
}

/** The day and the time of a version in full, for the hint of its date. */
export const wholeDate = (at: string, lang: string) =>
  dayText(at, lang.startsWith("en") ? "en" : "ru", { hour: "2-digit", minute: "2-digit" });

export const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : undefined);
