// What a row of «Приложения» says about its place: one state, one word, one button. The words come from the codes of
// the service (families.py) and from what was pressed in this visit (visit.ts).
import type { TFunction } from "i18next";
import { chatName, dayText, formatTime } from "../../ui/format";
import type { InfoTone } from "../../ui/InfoTip";
import type { Place } from "./connections";
import type { visit } from "./visit";

/** What the button of a row does. */
export type Deed = "connect" | "site" | "step" | "link" | "replace" | "open" | "address" | "renew";
/** The entries of «…». */
export type Entry = "check" | "look" | "crystals" | "off" | "remove";

export interface View {
  /** The line under the name. */
  state?: string;
  /** «Подключено»: green, with what differs from the usual right and the day after it. */
  ok?: boolean;
  /** A wheel after the line. */
  works?: boolean;
  /** In the place of that line, red; why — behind its sign. */
  fault?: string;
  why?: string;
  /** The words of the mark after the name. */
  info?: string;
  tone?: InfoTone;
  button?: { word: string; deed: Deed; busy?: boolean };
  menu: Entry[];
  /** Not connected, and nothing there waits for the person: «Подключить всё» is for such places. */
  loose?: boolean;
}

export interface Around {
  visit: ReturnType<typeof visit.now>;
  /** Sites that ask for access right now. */
  asking: ReadonlySet<string>;
  /** Keys whose app still has the earlier address. */
  moved: ReadonlySet<string>;
  now: number;
  lang: string;
}

/** Names of our own; the others are called as they call themselves. */
const NAMED = ["claude-desktop", "claude-web", "codex", "chatgpt"];
export const SITES = ["claude-web", "chatgpt"];
/** The site a sign-in comes from. */
export const siteOf = (host: string) => SITES.find((id) => appOfSite(id) === chatName(host));
export const appOfSite = (id: string) => (id === "chatgpt" ? "ChatGPT" : "Claude");

export const isProgramPlace = (p: Place) => p.kind === "local" || p.kind === "wsl";
export const isDistro = (p: Place) => p.kind === "wsl" && !p.program;

/** The name of a row. */
export function nameOf(t: TFunction, p: Place): string {
  if (p.kind === "sign_in") return (p.where && chatName(p.where)) || p.name;
  return p.kind !== "wsl" && p.program && NAMED.includes(p.program) ? t(`apps.name.${p.program}`) : p.name;
}
/** The same where it stands alone, in a message or in the name of a button. */
export const fullName = (t: TFunction, p: Place) =>
  isProgramPlace(p) && p.program && p.where ? `${nameOf(t, p)} · ${p.where}` : nameOf(t, p);

/** The program as a sentence calls it: «Перезапустите ChatGPT». */
function called(p: Place): string {
  if (p.kind === "site") return appOfSite(p.id);
  if (p.kind === "local" && p.program === "claude-desktop") return "Claude";
  if (p.kind === "local" && p.program === "codex") return "ChatGPT";
  return p.program === "gemini" ? "Gemini" : p.name;
}

/** Who holds the rights of a place in GET /rights: the program, wherever it runs, or each access of a site. */
export const holders = (p: Place): string[] =>
  isProgramPlace(p) ? (p.program ? [p.program] : []) : p.grants.map((id) => `grant:${id}`);

/** «сегодня», «вчера», «12 декабря». */
export function dayWord(at: string, lang: string, now = Date.now()): string {
  const midnight = (x: number | string) => new Date(x).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  if (days < 0 || days > 1) return dayText(at, lang);
  return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-days, "day");
}

/** What the press will do; nothing where the name says it all. */
function before(t: TFunction, p: Place): Pick<View, "info" | "tone"> {
  if (p.note === "account_copy") return { info: t("apps.hint.twice_before"), tone: "warning" };
  if (p.kind === "wsl") return { info: t("apps.hint.wsl", { name: p.name, where: p.where }) };
  if (p.kind === "site" && p.id === "chatgpt")
    return { info: `${t("apps.hint.chatgpt")}\n${t("apps.hint.plugins")}` };
  if (p.kind === "site") return { info: t(`apps.hint.${p.id}`) };
  if (p.program === "claude-desktop") return {};
  if (p.program === "codex") return { info: t("apps.hint.codex") };
  if (p.does === "plugin") return { info: t("apps.hint.plugin") };
  if (p.program === "vscode") return { info: t("apps.hint.ask") };
  return { info: t("apps.hint.settings", { name: p.name }) };
}

/** What to do in the program so that it comes. */
function waiting(t: TFunction, p: Place): string {
  const own = OWN_WAY.includes(p.program ?? "") && !(p.kind === "wsl" && p.program === "codex");
  return t(`apps.wait.${own ? p.program : "other"}`);
}
const OWN_WAY = ["claude-code", "claude-desktop", "codex", "vscode", "gemini"];

/** Why a press came to nothing, in the words of its code. */
export function whyOf(t: TFunction, p: Place): string {
  const code = p.reason === "two_servers" ? "other_entry" : (p.reason ?? "refused");
  // where a step helps, nobody is told to press again
  return t(`apps.why.${code === "refused" && p.step ? "refused_step" : code}`, { name: called(p) });
}

/** What the first press does: where it is known what stands in its way, the window of that opens. */
function firstDeed(p: Place): Deed {
  if (p.state === "choose") return "replace";
  if (p.step?.kind === "link") return "link";
  return p.step?.kind === "paste" ? "step" : "connect";
}

const button = (t: TFunction, word: string, deed: Deed, busy?: boolean) => ({
  word: t(`apps.do.${word}`),
  deed,
  busy,
});

export function viewOf(t: TFunction, p: Place, at: Around): View {
  const work = at.visit.work.get(p.id);
  if (work === "check") return { state: t("apps.state.checking"), works: true, menu: [] };
  const view = isProgramPlace(p) ? program(t, p, at, work === "connect") : access(t, p, at);
  return work === "off" ? { ...view, works: true, menu: [] } : view;
}

function program(t: TFunction, p: Place, at: Around, works: boolean): View {
  if (works || p.state === "connecting")
    return { state: t("apps.state.connecting"), button: button(t, "connect", "connect", true), menu: [] };
  const menu: Entry[] = [];
  if (p.state === "connected" && p.menu.includes("check")) menu.push("check");
  if (p.menu.includes("crystals")) menu.push("crystals");
  if (p.menu.includes("look") && menu.length) menu.push("look");
  if (p.menu.includes("disconnect")) menu.push("off");
  const known = p.reason === "parts" || p.reason === "twice" || p.reason === "old_plugin";
  if (p.reason === "old_plugin" && !p.action)
    return { state: t("apps.state.update"), info: t("apps.why.old_app"), tone: "warning", menu };
  if (p.action === "repair")
    return known
      ? {
          state: t("apps.state.update"),
          info: whyOf(t, p),
          tone: "warning",
          button: button(t, "update", "connect"),
          menu,
        }
      : {
          fault: t("apps.state.failed"),
          why: whyOf(t, p),
          button: button(t, "again", "connect"),
          menu,
        };
  if (p.state === "connected") {
    const note = p.note === "account_copy" ? "twice" : p.note === "several_plugins" ? "several" : null;
    const info = note ? { info: t(`apps.hint.${note}`), tone: "warning" as const } : {};
    return { state: t("apps.state.connected"), ok: true, ...info, menu };
  }
  if (p.state === "waiting") {
    const state = t(p.does === "ask" ? "apps.state.confirm" : "apps.state.restart", { name: called(p) });
    return { state, info: waiting(t, p), tone: "warning", menu };
  }
  const deed = firstDeed(p);
  const off: View = { ...before(t, p), button: button(t, "connect", deed), menu: [], loose: true };
  if (!at.visit.pressed.has(p.id)) return off;
  switch (p.state) {
    case "choose":
      return {
        state: t("apps.state.here"),
        info: whyOf(t, p),
        tone: "warning",
        button: button(t, "replace", "replace"),
        menu: [],
      };
    case "step":
      if (deed === "link")
        return {
          state: t("apps.state.confirm", { name: p.name }),
          info: waiting(t, p),
          tone: "warning",
          button: button(t, "show", "link"),
          menu: [],
        };
      return {
        state: t("apps.state.step"),
        info: p.kind === "wsl" ? `${whyOf(t, p)}\n${t("apps.why.command")}` : whyOf(t, p),
        tone: "warning",
        button: button(t, "show", "step"),
        menu: [],
      };
    case "failed":
      return {
        fault: t("apps.state.failed"),
        why: whyOf(t, p),
        button: button(t, "again", "connect"),
        menu: [],
        loose: true,
      };
    default:
      return off;
  }
}

/** A site, a sign-in of an app amemo does not know, a key. */
function access(t: TFunction, p: Place, at: Around): View {
  const site = p.kind === "site";
  const off: View = { ...before(t, p), button: button(t, "connect", "site"), menu: [], loose: true };
  if (site && at.asking.has(p.id)) return { state: t("apps.state.asks"), menu: [] };
  const until = at.visit.waits.get(p.id);
  if (until !== undefined) {
    const name = called(p);
    if (at.now >= until)
      return {
        fault: t("apps.state.late", { name }),
        button: button(t, "again", "site"),
        menu: ["remove"],
        loose: true,
      };
    const time = formatTime(new Date(until).toISOString(), at.lang);
    return {
      state: t("apps.state.until", { name, time }),
      info: t(`apps.wait.${p.id}`),
      tone: "warning",
      button: button(t, "show", "site"),
      menu: ["remove"],
    };
  }
  if (p.state === "restored") {
    const state = t("apps.state.restored");
    if (p.kind === "key")
      return {
        state,
        info: t("apps.hint.restored"),
        button: button(t, "renew", "renew"),
        menu: ["remove"],
      };
    return { state, button: site ? button(t, "connect", "site") : undefined, menu: ["remove"] };
  }
  const given = p.grants.length > 0;
  // both sites need the address: only the one that was pressed says that it is on its way
  const wanted = given || at.visit.pressed.has(p.id);
  if (p.reason === "address_wait" && wanted)
    return {
      state: t("apps.state.getting"),
      works: true,
      button: given ? undefined : button(t, "show", "site"),
      menu: [],
    };
  if (!given) return off;
  const menu: Entry[] = ["crystals", "off"];
  const paste = {
    info: t("apps.wait.moved", { name: nameOf(t, p) }),
    tone: "warning" as const,
    button: p.kind === "key" ? button(t, "connect", "address") : undefined,
  };
  if (p.reason === "address_closed")
    return { state: t("apps.state.closed"), button: button(t, "open", "open"), menu };
  if (p.reason === "address_down") return { fault: t("apps.state.down"), why: t("apps.why.down"), menu };
  if (p.reason === "address_changed")
    return site
      ? { state: t("apps.state.moved"), button: button(t, "connect", "site"), menu }
      : { state: t("apps.state.moved"), ...paste, menu };
  if (at.moved.has(p.id)) return { state: t("apps.state.moved"), ...paste, menu };
  const odd = p.note === "unverified" && { info: t("apps.hint.unproved"), tone: "warning" as const };
  if (p.state === "connected") return { state: t("apps.state.connected"), ok: true, ...odd, menu };
  // let in, but nobody has come with it yet: nothing is lost with it, so nothing is asked
  return {
    state: t("apps.state.new"),
    ...odd,
    ...(p.kind === "key" && { info: t("apps.wait.key", { name: p.name }), tone: "warning" as const }),
    menu: ["crystals", "remove"],
  };
}
