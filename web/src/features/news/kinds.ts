import type { TFunction } from "i18next";
import type { components } from "../../api/schema";
import { agentName, dayText, formatTime, formatValue, usd } from "../../ui/format";
import { drawTitle } from "../../ui/textMarks";
import { budgetText, heldText } from "../chat/jobState";
import { sentence } from "../kinds/shown";
import { backupFault, lastCopy } from "../settings/backup/words";
import { shownId } from "../settings/identity/api";
import { needId } from "./state";
import "../chat/dialogue-i18n/CatalystTexts";
import "./i18n/load";

export type S = components["schemas"];
export type Need = S["Need"];
export type Wait = Pick<S["CatalystProposal"], "retry" | "late">;
export type Kind = keyof S["NeedValues"];
export type Place = S["NeedPlace"];
export type Side = NonNullable<S["NeedValues"]["two_values"]>["sides"][number];
export type Action = "left" | "right" | "both" | "open" | "undo" | "copy" | "show" | `atm:${string}`;
export type Button = { label: string; action: Action };
/** as: a value, or the words of a document; neither is cut (news.css). */
export type Fact = {
  text: string;
  ref?: string;
  place?: Place | null;
  path?: boolean;
  rest?: string;
  files?: { names: { key: string; name: string }[]; phoneRest: string };
  as?: "value" | "quote";
};
type Target = "record" | "values" | "documents" | "team" | "autobackup";

export const values = <K extends Kind>(row: Need, _kind: K) => row.values as NonNullable<S["NeedValues"][K]>;
export const titleOf = (row: Need, n = 0) => row.refs[n]?.title || row.refs[n]?.ref || "";
export const recordOf = (row: Need) => row.refs[row.kind === "answered" ? 1 : 0]?.ref ?? "";
export function versionOf(row: Need) {
  if (row.kind === "versions") return values(row, "versions").version;
  if (row.kind === "declined") return needId(row);
}
export const groupOf = (row: Need) => row.items.length > 0;
/** An edit of Catalyst that merges two records: the second one is named beside the first. */
export const joins = (row: Need) => row.kind === "edit" && !groupOf(row) && row.refs.length > 1;
// time can help these, another press the ones after them; for the rest only a change of what they name does
const TIMED = ["provider_limit", "provider_refused", "provider_failed", "provider_timeout"];
const AGAIN = ["independent_review", "amount_spent", "key_changed", "replan_limit", "ready"];
/** What the buttons of a job that waits do: the left one spends nothing, the right one lets it go on. A wait
 *  is offered only where time can help, and going on only where it does not bring the same question back. */
export function waysOf({ reason, retry, clients }: NonNullable<S["NeedValues"]["paid"]>) {
  const key = clients.length > 0;
  const signs = reason === "provider_refused" || reason === "connection_required";
  const waits = TIMED.includes(reason) || (reason === "runs_limit" && retry !== null);
  return {
    left: !key || !waits ? "cancel" : signs ? "sign" : "wait",
    right: key ? "confirm" : signs ? "sign" : waits || AGAIN.includes(reason) ? "resume" : null,
  } as const;
}
export const whoOf = (row: Need, lang: string) =>
  row.who?.name || row.who?.client || agentName(row.who?.agent, lang);
export const shortId = (id?: string | null) => {
  const name = shownId(id) || id || "";
  const chars = name.replaceAll("-", "");
  return (chars.slice(0, 4) + " " + chars.slice(4, 8)).trim();
};
export const cut = (text: string) =>
  text.length <= 60 ? text : `${text.slice(0, 60).replace(/\s+\S*$/, "")}…`;
export const together = (text: string) =>
  drawTitle(text)
    .replace(/([\p{L}№]) (?=(?:№ )?\d+(?:[»”]|$))/gu, "$1\u00a0")
    .replace(/(\d) (?=\p{L})/gu, "$1\u00a0")
    .replace(/(^|\s)(в|к|с|у|о|из|на|по|от|до|за|для) (?=\p{L})/giu, "$1$2\u00a0")
    .replace(/(\p{L})\/(?=\p{L})/gu, "$1/\u2060")
    .replace(/: (?=\d+$)/, ":\u00a0");

const today = (at: string) => new Date(at).toDateString() === new Date().toDateString();

export function when(at: string | null, t: TFunction, lang: string) {
  if (!at) return "";
  const day = today(at) ? t("changes.today").toLocaleLowerCase(lang) : dayText(at, lang);
  return `${day}, ${formatTime(at, lang)}`;
}

export function changeText(row: Need, t: TFunction, lang: string) {
  const { fields, value } = values(row, "edit");
  if (value) return `${formatValue(value.before, lang)} → ${formatValue(value.after, lang)}`;
  const names = (fields ?? []).map((name) => t(`news.${name}`, { defaultValue: t("news.body") }));
  return sentence([...new Set(names)].join(", "), lang);
}

export function minutes(until: string) {
  return Math.max(0, Math.ceil((Date.parse(until) - Date.now()) / 60_000));
}

export function describeNeed(row: Need, t: TFunction, lang: string, inside = false, atRecord = false) {
  const who = whoOf(row, lang);
  const crystal = row.crystal?.name ?? "";
  const { n, kind, items } = row;
  const group = groupOf(row);
  const first = titleOf(row);
  const word = (key: string) => t(`news.${key}`);
  let name = first;
  let question = "";
  let target: Target | undefined;
  let facts: Fact[] = [];
  let buttons: Button[] = [];
  let left = "";
  let right = "";
  const fact = (...parts: (string | null | undefined)[]) => {
    facts = parts.flatMap((text) => (text ? [{ text }] : []));
  };
  const button = (label: string, action: Action = "right") => {
    buttons = [{ label: word(label), action }];
  };
  const pair = (a: string, b: string, l: string, r: string) => {
    buttons = [
      { label: word(a), action: "left" },
      { label: word(b), action: "right" },
    ];
    left = word(l);
    right = word(r);
  };
  const either = (a: string, b: string) => {
    question = t("news.either", { name: cut(name), a, b });
    buttons = [
      { label: a, action: "left" },
      { label: b, action: "right" },
    ];
    left = t("news.chosen", { value: a });
    right = t("news.chosen", { value: b });
  };
  const day = (at: string | null) => (at ? dayText(at, lang, { month: "short" }) : "");
  const names = (get: (one: Need) => string, limit = 3) => {
    const shown = items.slice(0, limit).map((one) => ({ key: one.key, name: get(one) }));
    const rest = (count: number) => (n > count ? t("news.andMore", { n: n - count }) : "");
    const text = shown.map((one) => one.name).join(", ");
    const files = kind === "file" ? { names: shown, phoneRest: rest(1) } : undefined;
    facts = [{ text, rest: rest(shown.length), files }];
  };
  const crystalFact = t("news.crystal", { name: crystal });
  switch (kind as Kind) {
    case "ask": {
      const v = values(row, "ask");
      const id = shortId(v.person_id);
      const number = id && t("news.number", { id });
      name = who;
      target = "team";
      if (group) {
        question = t("news.groupAsk", { name: crystal, n });
        names((one) => whoOf(one, lang));
        facts.push({ text: word("readOnly") });
        pair("refuseAll", "letAll", "refused", "invitedAll");
      } else if (v.known) {
        question = t("news.known", { who, records: t("news.records", { count: v.records ?? 0 }) });
        fact(crystalFact, number);
        button("compareId", "open");
        left = word("refused");
        right = word("invited");
      } else {
        question = t("news.ask", { who, name: crystal });
        fact(inside ? "" : word("readOnly"), number);
        pair("refuse", "let", "refused", "invited");
      }
      break;
    }
    case "accepted":
      question = t("news.join", { name: crystal });
      button("connect");
      right = word("connected");
      break;
    case "new_id":
      question = t("news.newId", { who });
      target = "team";
      fact(shortId(values(row, "new_id").id), word("askInPerson"));
      pair("refuse", "accept", "refused", "accepted");
      break;
    case "mine": {
      const { computer, id } = values(row, "mine");
      question = computer ? t("news.mine", { name: computer }) : word("unnamed");
      const code = shownId(id);
      if (code) facts.push({ text: code, as: "value" });
      if (row.at) facts.push({ text: t("news.signed", { when: when(row.at, t, lang) }) });
      pair("no", "let", "disconnected", "yours");
      break;
    }
    case "made_on":
      question = t("news.madeOn", { name: values(row, "made_on").computer ?? "" });
      pair("notMe", "confirm", "refused", "confirmed");
      break;
    case "signin": {
      const v = values(row, "signin");
      question = t("news.signin", { who });
      fact(v.host, t("news.within", { n: minutes(v.until) }));
      pair("refuse", "access", "refused", "given");
      break;
    }
    case "folder": {
      const { path, folder } = values(row, "folder");
      question = t("news.folder", { name: crystal, folder });
      facts = [{ text: path, path: true }];
      pair("refuse", "allow", "refused", "allowed");
      break;
    }
    case "file":
      target = "documents";
      if (group) {
        question = t("news.groupFile", { who, n });
        names((one) => values(one, "file").file);
        pair("refuseFiles", "giveAll", "refused", "filesGiven");
      } else {
        const { file, path } = values(row, "file");
        name = file;
        question = t("news.file", { who, name: cut(file) });
        facts = [{ text: path.slice(0, -file.length).replace(/[\\/]+$/, ""), path: true }];
        pair("refuse", "give", "refused", "fileGiven");
      }
      break;
    case "key":
      question = word("key");
      fact(word("risk"));
      pair("later", "save", "inMonth", "saved");
      break;
    case "login":
      question = word("login");
      fact(who);
      button("sign");
      right = word("in");
      break;
    case "paid": {
      const v = values(row, "paid");
      const clients: Record<string, string> = { "claude-api": "Anthropic", "codex-api": "OpenAI" };
      const client = clients[v.clients[0] ?? ""] ?? v.clients[0] ?? "";
      const cost = v.total_cost ?? v.cost;
      const price = v.total_cost == null ? "news.priceStep" : "news.price";
      const ways = waysOf(v);
      const why =
        v.reason === "key_budget"
          ? budgetText(t, v.intent)
          : t(`news.why.${v.reason}`, { name: who || word("programs"), defaultValue: "" }) ||
            heldText(t, v.reason);
      question =
        ways.right === "confirm"
          ? t("news.forMoney", { why })
          : ways.right === "resume" && v.reason !== "ready" // these words ask already
            ? t("news.goOn", { why })
            : why;
      const named = t(`dialogue.job_kind.${v.intent}`, { defaultValue: t("dialogue.job_kind.chat") });
      fact(
        v.text ? `«${v.text}»` : named,
        client && t("news.apiKey", { name: client.charAt(0).toUpperCase() + client.slice(1) }),
        !client || cost == null ? "" : t(price, { price: usd(cost, lang) }),
      );
      const said = {
        cancel: ["stop", "stopped"],
        wait: ["hold", "held"],
        sign: ["sign", "waiting"],
        confirm: ["go", "goes"],
        resume: ["go", "goes"],
      } as const;
      const [stop, stopped] = said[ways.left];
      if (ways.right) {
        const [go, goes] = said[ways.right];
        pair(stop, go, stopped, goes);
      } else {
        button(stop, "left");
        left = word(stopped);
      }
      break;
    }
    case "backup": {
      const v = values(row, "backup");
      target = "autobackup";
      question = word("backup");
      fact(backupFault(t, v.reason, v.name), lastCopy(v.last, t, lang));
      button("retry");
      break;
    }
    case "refuted": {
      const v = values(row, "refuted");
      target = "record";
      if (v.says && v.value) {
        const a = formatValue(v.value, lang);
        const b = formatValue(v.says, lang);
        either(a, b);
        facts = [
          { text: `${a} – ${word("here")}`, as: "value" },
          { text: `${b} –`, place: row.place, as: "value" },
        ];
      } else {
        name = v.claim ?? "";
        question = name ? t("news.otherwise", { name: cut(name) }) : word("other");
        const said = row.place?.quote;
        facts = [{ text: said ? `«${said}»` : "", place: row.place, as: said ? "quote" : undefined }];
        pair("keep", "removeRecord", "kept", "gone");
      }
      break;
    }
    case "two_values": {
      const { property, sides } = values(row, "two_values");
      target = "values";
      name = property.label || first;
      const amounts = sides.map((s) => formatValue(s.value, lang));
      if (amounts.length === 2 && amounts.every((v) => v && v.length <= 15)) {
        either(amounts[0] ?? "", amounts[1] ?? "");
        facts = sides.map((s, i) => ({
          ref: s.ref,
          text: `${amounts[i]} –${s.place ? "" : ` ${s.title ?? word("here")}`}`,
          place: s.place,
          as: s.place ? "value" : undefined,
        }));
      } else {
        question = t("news.values", { name: cut(name) });
        fact(...amounts);
        button("compare", "open");
      }
      break;
    }
    case "edit":
      target = "record";
      if (group) {
        const doubles = items.every(joins);
        question = t(doubles ? "news.groupDouble" : "news.groupEdit", { who, n });
        names((one) => titleOf(one), 2);
        if (doubles) pair("keepDoubles", "mergeAll", "keptDoubles", "joinedAll");
        else pair("keepAll", "acceptAll", "stayAll", "acceptedAll");
      } else if (joins(row)) {
        const other = titleOf(row, 1);
        // in a group the line over them has said what they are
        const key = first === other ? (inside ? "one" : "doubleOne") : inside ? "two" : "double";
        const found = (shown: (text: string) => string) =>
          t(`news.${key}`, { name: shown(first), other: shown(other) });
        question = found(cut);
        name = found(String);
        fact(changeText(row, t, lang));
        pair("keepBoth", "merge", "keptBoth", "joined");
      } else {
        question = atRecord ? t("news.editHere", { who }) : t("news.edit", { who, name: cut(first) });
        fact(changeText(row, t, lang));
        pair("keepMine", "accept", "stays", "accepted");
      }
      break;
    case "deviation":
      name = titleOf(row, 1);
      target = "record";
      question = t("news.depart", { who, name: cut(name) });
      fact(values(row, "deviation").text);
      pair("keepDecision", "agree", "staysDecision", "agreed");
      break;
    case "versions": {
      target = "record";
      question = group
        ? t("news.groupVersions", { n })
        : atRecord
          ? word("versionsHere")
          : t("news.versions", { name: cut(first) });
      if (group) fact(crystalFact);
      else {
        const v = values(row, "versions");
        fact(inside ? "" : t("news.own", { day: day(v.mine) }), `${who}, ${day(v.theirs)}`);
      }
      button("compare", "open");
      left = word("stays");
      right = word("replaced");
      break;
    }
    case "import":
      target = "record";
      if (group) {
        name = values(row, "import").file ?? "";
        question = t("news.import", { name: cut(name), n });
        fact(t("news.imported", { when: when(row.at, t, lang) }));
        pair("keepAll", "takeFile", "stayAll", "takenFile");
      } else {
        question = atRecord ? values(row, "import").file || sentence(word("edited"), lang) : first;
        fact(changeText(row, t, lang));
        pair("keepMine", "take", "stays", "taken");
      }
      break;
    case "rule":
      target = "record";
      question = t(values(row, "rule").kind ? "news.rule" : "news.ownRule", { who, name: cut(name) });
      pair("keep", "remove", "kept", "gone");
      break;
    case "refused":
      target = "team";
      question = t("news.rejected", { name: crystal, n });
      fact(sentence(values(row, "refused").reason ?? "", lang));
      button("open", "open");
      right = word("sent");
      break;
    case "answered":
      question = t("news.reply", { who });
      target = "record";
      fact(t("news.replyText", { name: first, text: values(row, "answered").text ?? "" }));
      button("read");
      right = word("seen");
      break;
    case "declined":
      target = "record";
      question = group ? t("news.groupDeclined", { n }) : t("news.declined", { name: cut(name) });
      fact(group ? crystalFact : `${who}, ${day(row.at)}`);
      button(group ? "show" : "open", group ? "show" : "right");
      right = word("seen");
      break;
    case "tidy":
      question = t("news.tidy", { records: t("news.records", { count: n }) });
      pair("skip", "tidyNow", "skipped", "next");
      break;
  }
  const singleLink = buttons[0]?.action !== "open" && !["declined", "answered"].includes(kind);
  const link = inside || (!group && singleLink);
  return { question, name, facts, buttons, left, right, target, link: link && !!target };
}

export const choice = (row: Need, action: string) =>
  row.kind === "rule" ? (action === "right" ? "left" : "right") : action;

export function outcome(row: Need, action: string | null, t: TFunction, lang: string, wait?: Wait) {
  if (wait?.retry) {
    const at = new Date(wait.retry * 1000).toISOString();
    if (wait.late) return t("news.tooLate", { when: when(at, t, lang) });
    return t("news.until", { time: today(at) ? formatTime(at, lang) : when(at, t, lang) });
  }
  if (wait?.late) return t("news.noRetry");
  if (action === "finished") return t("news.finished");
  if (action === "stopped") return t("news.stopped");
  if (action === "both") return t(values(row, "two_values").sides.length === 2 ? "news.both" : "news.all");
  if (action?.startsWith("atm:")) {
    const side = values(row, "two_values").sides.find((s) => s.ref === action);
    if (side) return t("news.chosen", { value: formatValue(side.value, lang) });
  }
  const v = describeNeed(row, t, lang);
  return (action === "left" ? v.left : action === "right" ? v.right : "") || t("news.answered");
}
