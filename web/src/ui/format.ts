import type { TFunction } from "i18next";
import type { components } from "../api/schema";
import { MARKED, parseCallout, WIKI, wikiParts } from "./textMarks";

// Значения, единицы, размеры и даты словами — одно место на весь интерфейс.

const UNITS: Record<string, { ru: string; en: string }> = {
  Cel: { ru: "°C", en: "°C" },
  K: { ru: "K", en: "K" },
  s: { ru: "с", en: "s" },
  min: { ru: "мин", en: "min" },
  h: { ru: "ч", en: "h" },
  d: { ru: "сут", en: "d" },
  "%": { ru: "%", en: "%" },
  hPa: { ru: "гПа", en: "hPa" },
  kPa: { ru: "кПа", en: "kPa" },
  Pa: { ru: "Па", en: "Pa" },
  V: { ru: "В", en: "V" },
  A: { ru: "А", en: "A" },
  "A.h": { ru: "А·ч", en: "A·h" },
  W: { ru: "Вт", en: "W" },
  m: { ru: "м", en: "m" },
  mm: { ru: "мм", en: "mm" },
  m2: { ru: "м²", en: "m²" },
  cm2: { ru: "см²", en: "cm²" },
  "m/s": { ru: "м/с", en: "m/s" },
  "1": { ru: "", en: "" },
};

/** The units that have a word of their own here. */
export const UNIT_CODES: readonly string[] = Object.keys(UNITS);

// составные единицы UCUM («m2.K/W», «W/(m2.K)», «kN/m2»): по атомам — словарь, степени — надстрочные цифры
const ATOM: Record<string, { ru: string; en: string }> = {
  m: { ru: "м", en: "m" },
  mm: { ru: "мм", en: "mm" },
  cm: { ru: "см", en: "cm" },
  km: { ru: "км", en: "km" },
  K: { ru: "К", en: "K" },
  Cel: { ru: "°C", en: "°C" },
  W: { ru: "Вт", en: "W" },
  kW: { ru: "кВт", en: "kW" },
  N: { ru: "Н", en: "N" },
  kN: { ru: "кН", en: "kN" },
  Pa: { ru: "Па", en: "Pa" },
  kPa: { ru: "кПа", en: "kPa" },
  MPa: { ru: "МПа", en: "MPa" },
  kg: { ru: "кг", en: "kg" },
  g: { ru: "г", en: "g" },
  s: { ru: "с", en: "s" },
  h: { ru: "ч", en: "h" },
  J: { ru: "Дж", en: "J" },
  kJ: { ru: "кДж", en: "kJ" },
  d: { ru: "сут", en: "d" },
};
const SUP: Record<string, string> = { "2": "²", "3": "³", "4": "⁴", "-1": "⁻¹", "-2": "⁻²" };

function compound(code: string, en: boolean): string | null {
  let unknown = false;
  const out = code.replace(/([A-Za-z]+)(-?\d)?/g, (_, a: string, p?: string) => {
    const u = ATOM[a];
    if (!u) unknown = true;
    return (u ? (en ? u.en : u.ru) : a) + (p ? (SUP[p] ?? p) : "");
  });
  return unknown ? null : out.replace(/\./g, "·");
}

export function unitLabel(code: string | null | undefined, lang = "ru") {
  if (!code) return "";
  const u = UNITS[code];
  if (u) return lang.startsWith("en") ? u.en : u.ru;
  return compound(code, lang.startsWith("en")) ?? code;
}

const num = (n: number, lang: string) =>
  new Intl.NumberFormat(lang.startsWith("en") ? "en" : "ru", { maximumFractionDigits: 6 })
    .format(n)
    .replace("-", "−");

export interface ValueLike {
  value_text?: string | null;
  amount?: number | null;
  lower_bound?: number | null;
  upper_bound?: number | null;
  unit?: string | null;
}

/** «±2 %», «60 с», «0…100 %», «IP65». */
export function formatValue(v: ValueLike | null | undefined, lang = "ru"): string {
  if (!v) return "";
  const unit = unitLabel(v.unit, lang);
  const tail = unit ? ` ${unit}` : "";
  if (v.value_text) return `${v.value_text}${tail}`;
  if (v.amount != null) return `${num(v.amount, lang)}${tail}`;
  if (v.lower_bound != null || v.upper_bound != null) {
    const lo = v.lower_bound != null ? num(v.lower_bound, lang) : "";
    const hi = v.upper_bound != null ? num(v.upper_bound, lang) : "";
    if (lo && hi) return `${lo}…${hi}${tail}`;
    return lang.startsWith("en")
      ? `${lo ? `from ${lo}` : `to ${hi}`}${tail}`
      : `${lo ? `от ${lo}` : `до ${hi}`}${tail}`;
  }
  return "";
}

export function formatSize(bytes: number | null | undefined, lang = "ru") {
  if (bytes == null) return "";
  const en = lang.startsWith("en");
  const units = en ? ["B", "KB", "MB", "GB"] : ["Б", "КБ", "МБ", "ГБ"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  // the unit never leaves its number for the next line
  return `${new Intl.NumberFormat(en ? "en" : "ru", { maximumFractionDigits: i ? 1 : 0 }).format(n)}\u00a0${units[i]}`;
}

export function formatDate(at: string, lang = "ru", withTime = false) {
  return new Intl.DateTimeFormat(lang.startsWith("en") ? "en" : "ru", {
    day: "numeric",
    month: "long",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(new Date(at));
}

/** A day in words, with the year only when it is not this year: «12 мая», «12 мая 2025 г.»; `parts` — a short month,
 * the time. */
export function dayText(at: Date | string | number, lang: string, parts: Intl.DateTimeFormatOptions = {}) {
  const d = new Date(at);
  const year = d.getFullYear() === new Date().getFullYear() ? {} : ({ year: "numeric" } as const);
  return d.toLocaleString(lang, { day: "numeric", month: "long", ...year, ...parts });
}

/** A day of the next weeks needs no year, also at the end of December: «3 января». */
export const soonDay = (at: Date, lang: string) =>
  at.toLocaleDateString(lang, { day: "numeric", month: "long" });

export function formatTime(at: string, lang = "ru") {
  return new Intl.DateTimeFormat(lang.startsWith("en") ? "en" : "ru", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));
}

/** So many names of what was left out are written; the rest is a number. */
const NAMED = 5;

/** Each name once: «a.pdf, b.pdf, c.pdf, d.pdf, e.pdf +2». */
export function namesText(names: string[]) {
  const once = [...new Set(names)];
  return once.slice(0, NAMED).join(", ") + (once.length > NAMED ? ` +${once.length - NAMED}` : "");
}

type Person = { uid: string; name?: string | null } | null | undefined;

export function creditName(credit: components["schemas"]["RevisionCredit"] | undefined, t: TFunction) {
  const writer = credit?.writer;
  if (!writer) return t("search.authorUnknown");
  if (writer.startsWith("person:")) return credit?.person?.name || writer.slice(7);
  if (!writer.startsWith("model:")) return t("search.authorUnknown");
  const id = credit?.role ?? (isKeeper(writer) ? "catalyst" : null);
  const role = id
    ? t(`search.writerRole.${id}`, { defaultValue: t("search.authorAgent") })
    : t("search.authorAgent");
  const model = [modelTitle(credit?.observed_model), effortTitle(credit?.effort)].filter(Boolean).join(" ");
  return [role, model].filter(Boolean).join(" · ");
}

/** On a server a program carries its member at the end: «model:claude-code.anna» → «model:claude-code». A number of a
 * version stays (model:gpt-5.2), the address of a site (model:cloud-claude.ai-00dd) and the name of a person too
 * (identity.at_home of the service). */
export const programOf = (agent: string) =>
  agent.replace(/^(model:cloud-.*?-[0-9a-f]{4}|model:(?!cloud-).*?)\.[a-z].*$/, "$1");

/** Внутреннее имя агента Каталиста (authorship.KEEPER_AGENT службы). */
export const KEEPER_AGENT = "model:keeper";
/** The agent of the merges the Catalyst makes itself (merges.CATALYST of the service): the same Catalyst on screen. */
export const MERGING_AGENT = "model:amemo-catalyst";
export const isKeeper = (agent: string | null | undefined) => !!agent && programOf(agent) === KEEPER_AGENT;
export const isCatalyst = (agent: string | null | undefined) => isKeeper(agent) || agent === MERGING_AGENT;

/** Имя чата по адресу, куда уходит вход (как oauth.KNOWN_HOSTS): имени, которым чат назвал себя, не верим. */
const CHATS: Record<string, string> = {
  "claude.ai": "Claude",
  "claude.com": "Claude",
  "chatgpt.com": "ChatGPT",
};
export const chatName = (host: string): string => CHATS[host] ?? host;

/** The address in an OAuth writer, without the suffix of this sign-in (oauth.agent_for). */
export function siteName(client: string) {
  const host = /^cloud-(?!key-)(.+)-[0-9a-f]{4}$/.exec(client)?.[1];
  if (!host) return undefined;
  return Object.hasOwn(CHATS, host) ? `${chatName(host)} Cloud` : host;
}

/** amemo itself (an update, the import of links): the names model:amemo-… belong to the program (identity.py). */
export const isAmemo = (agent: string | null | undefined) =>
  !!agent?.startsWith("model:amemo-") && !isCatalyst(agent);

/** The name of a client agent as people write it: «claude-code» → «Claude Code», «codex» → «Codex». */
export function agentTitle(name: string): string {
  const site = siteName(name);
  if (site) return site;
  const known: Record<string, string> = {
    opencode: "OpenCode",
    openai: "OpenAI",
    chatgpt: "ChatGPT",
    gpt: "GPT",
  };
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => known[w.toLowerCase()] ?? w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** Подпись справа не повторяет название строки. */
export function besideTitle(title: string, word?: string) {
  const clean = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  return word && clean(word) !== clean(title) ? word : "";
}

// Keep case in units (mW and MW differ), and signs and thousands attached to their number.
const quantity = (s: string) =>
  s
    .trim()
    .replace(/\s+/g, " ")
    .replace(/ [‐‑–-] /g, " — ")
    .replace(/[−‐‑–]/g, "-")
    .replace(/\+\/-/g, "±")
    .replace(/\.{3}/g, "…")
    .replace(/([±+…<>≤≥≈-]) (?=\d)/g, "$1")
    .replace(/(\d) (?=\d{3}(?!\d)|[%°\p{L}…])/gu, "$1");

export function valueBesideTitle(title: string, value?: string) {
  if (!value) return "";
  const name = quantity(title);
  const end = quantity(value);
  if (!end || !name.endsWith(end)) return value;
  const before = name.slice(0, -end.length);
  if (before && !/[:= ]$/.test(before)) return value;
  if (/(?:^| )(?:до|от|from|to) $/i.test(before)) return value;
  return "";
}

/** A model id as people say it: claude-opus-5-6 → «Opus 5.6», gpt-5.2-codex → «GPT-5.2 Codex»; unknown ids stay. */
export function modelTitle(id: string | null | undefined): string {
  if (!id) return "";
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/i.exec(id);
  if (claude?.[1] && claude[2]) {
    return `${cap(claude[1])}\u00a0${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  }
  const gpt = /^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/i.exec(id);
  if (gpt?.[1]) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2].split("-").map(cap).join(" ")}` : ""}`;
  return id;
}

/** An effort as people say it: low → Low, xhigh → XHigh; unknown values stay. */
export function effortTitle(effort: string | null | undefined): string {
  if (!effort) return "";
  const known: Record<string, string> = {
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "XHigh",
    max: "Max",
  };
  return known[effort.toLowerCase()] ?? effort;
}

/** What wrote, for the «агент» bubble: the model with its effort («Opus 5.6 XHigh»); without a model, the client
 * («Claude Code»). */
export function writerTitle(agent: string | null | undefined, model?: string | null, effort?: string | null) {
  if (model) return [modelTitle(model), effortTitle(effort)].filter(Boolean).join(" ");
  return agent?.startsWith("model:") ? agentTitle(programOf(agent).slice("model:".length)) : "";
}

/** Plain text of an author (tooltips, aria, search): «person:anna» → «anna», «model:extractor» → «Extractor».
 * person — человек ревизии или события: у модели — для кого она писала: «Анна, Opus 5.6 XHigh» (with the model) or
 * «Анна, Claude Code». On screen use the Author component (ui/Author.tsx). */
export function agentName(
  agent: string | null | undefined,
  lang = "ru",
  person?: Person,
  model?: string | null,
  effort?: string | null,
) {
  if (!agent) return "";
  // единственное место имени Каталиста: внутреннее имя агента model:keeper не меняется
  if (isCatalyst(agent)) return lang.startsWith("en") ? "Catalyst" : "Каталист";
  if (isAmemo(agent)) return "amemo";
  const [kind, name] = programOf(agent).split(":", 2);
  const shown = person?.name?.trim();
  if (kind === "model") {
    const what = writerTitle(agent, model, effort);
    if (shown) return `${shown}, ${what}`;
    const client = agentTitle(name ?? "");
    return model ? `${client}, ${what}` : client;
  }
  return shown || (name ?? agent);
}

/** Who wrote, in a line of grey words: a person by name; a program by its own name, with the first name of the person it
 * wrote for in brackets when that is another one than the reader (hint — the full name); «Каталист»; «amemo». */
export function writerLine(
  agent: string | null | undefined,
  person: Person,
  me: string | null | undefined,
  lang = "ru",
): { text: string; hint?: string } {
  const name = person?.name?.trim() ?? "";
  if (!agent?.startsWith("model:") || isCatalyst(agent) || isAmemo(agent))
    return { text: agentName(agent, lang, person) || name };
  const program = agentTitle(programOf(agent).slice("model:".length));
  if (!name || person?.uid === me) return { text: program };
  const first = name.split(/\s+/)[0] ?? name;
  return { text: `${program} (${first})`, ...(first === name ? {} : { hint: `${program} (${name})` }) };
}

/** Money in US dollars from cents, as a person reads it: «$5», «$0,75». */
export function usd(cents: number, language: string) {
  return new Intl.NumberFormat(language, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: cents % 100 ? 2 : 0,
    minimumFractionDigits: cents % 100 ? 2 : 0,
  }).format(cents / 100);
}

/** The commands of TeX people write in notes; a backslash before any other word is a path or a login. */
const TEX_WORDS =
  "frac dfrac tfrac sqrt cdot cdots ldots dots times div pm mp le leq ge geq ne neq ll gg approx sim simeq " +
  "equiv propto infty partial nabla sum prod int iint oint lim log ln lg exp sin cos tan tg ctg cot arcsin " +
  "arccos arctan min max left right big Big bigl bigr Bigl Bigr text textbf textit mathrm mathbf mathit " +
  "mathcal mathbb operatorname overline underline bar hat vec dot ddot tilde quad qquad begin end to " +
  "rightarrow leftarrow Rightarrow Leftarrow Leftrightarrow mapsto in notin subset cup cap forall exists " +
  "circ degree prime langle rangle lfloor rfloor lceil rceil alpha beta gamma delta epsilon varepsilon zeta " +
  "eta theta vartheta iota kappa lambda mu nu xi pi rho sigma tau upsilon phi varphi chi psi omega Gamma " +
  "Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega";
const TEX = new Set(TEX_WORDS.split(" "));

/** A word of formula source: every command in it is known or takes braces; one unknown makes it a path. */
function isTex(word: string) {
  if (/^["'`«(]*([A-Za-z]:\\|\\\\)/.test(word)) return false;
  const commands = [...word.matchAll(/\\([a-zA-Z]+)(\{?)/g)];
  return commands.length > 0 && commands.every(([, name, brace]) => TEX.has(name ?? "") || brace !== "");
}

/** Formula source: a command, or an index or a power without a sentence around it. */
function hasTex(text: string) {
  if (text.split(/\s+/).some(isTex)) return true;
  return /[_^][{\p{L}\d]/u.test(text) && !/\p{Script=Cyrillic}{4,}/u.test(text);
}

/** «$x$», «$2a + b$»: Latin letters and numbers without words, or formula source («$5 … 6$» is money). */
function inDollars(text: string) {
  if (hasTex(text)) return true;
  return /^[\w({+\-−|]/.test(text) && !/\p{Script=Cyrillic}/u.test(text) && !/[\s(][A-Za-z]{3,}/.test(text);
}

/** Formula source without delimiters (a snippet cut inside a formula): a token with a TeX command and the short
 * math tokens around it (T_d, =, a, -) go together, so no stump of the formula is left. */
function dropTex(text: string) {
  const parts = text.split(/(\s+)/);
  const math = (w: string) => /^[\w{}()^=+\-*/.,:;<>|]{1,4}$/.test(w);
  const drop = parts.map(isTex);
  for (let i = 0; i < parts.length; i++) {
    if (!drop[i]) continue;
    for (let j = i - 1; j >= 0 && (/^\s+$/.test(parts[j] ?? "") || math(parts[j] ?? "")); j--) drop[j] = true;
    for (let j = i + 1; j < parts.length && (/^\s+$/.test(parts[j] ?? "") || math(parts[j] ?? "")); j++)
      drop[j] = true;
  }
  return parts.map((w, i) => (drop[i] ? " " : w)).join("");
}

/** A block of a formula goes when it is closed, or when it is cut off and formula source follows its mark. */
const block = (all: string, before: string, body: string, end: string) =>
  end || hasTex(body) ? `${before} ` : all;
const linkWords = (all: string, inside: string) => wikiParts(inside).words || all;
/** The head of a callout is a line of its own, as a heading is. */
const calloutHead = (all: string, line: string) => {
  const callout = parseCallout(line);
  return callout ? `## ${callout.lead}${callout.title}` : all;
};

/** A preview line of a record without its markup: formula source (TeX, closed or cut off) and the marks of Markdown
 * go, the words stay, and so do paths, money, «C#» and «T > 5». Used by the record card and by the search results. */
export function plainPreview(text: string) {
  const formulas = text
    .replace(/(^|[^$])\$\$([\s\S]*?)(\$\$|$)/g, block)
    // «\(» and «\[» inside a path («C:\(old)») open nothing
    .replace(/(^|[\s(«"„—–])\\\[([\s\S]*?)(\\\]|$)/g, block)
    .replace(/(^|[\s(«"„—–])\\\(([\s\S]*?)(\\\)|$)/g, block)
    // as in Markdown: no space inside the marks, no digit after them («from $5 to $7» is money)
    .replace(/(?<!\w)\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\w)/g, (all, x: string) => (inDollars(x) ? " " : all));
  const plain = dropTex(formulas)
    // links leave their words: [[record|words]], [words](address)
    .replace(WIKI, linkWords)
    .replace(/!?\[([^[\]\n]*)\]\([^()\s]*\)/g, "$1")
    .replace(/(?<=^|\s)(?:>[ \t]*)*(\[![^\n]*)/g, calloutHead)
    .replace(/(?<=(?:^|\s)(?:[-*+]|\d+[.)])[ \t]+)\[[ xX]\][ \t]+/g, "")
    .replace(MARKED, "$1")
    // a heading is a line of its own: a full stop keeps it apart from the text under it
    .replace(/(?<=^|\s)#{1,6}[ \t]+([^\n]*[\p{L}\p{N}»)])[ \t]*\n+(?=\s*\S)/gu, "$1.\n")
    // marks at the start of a line: a heading (also after a cut), a point of a list, a quotation
    .replace(/(^|\s)#{1,6}(?=\s)/g, "$1")
    .replace(/^[ \t]*[*>][ \t]+(?=[\p{L}«"[*_`])/gmu, "")
    // the borders of a table
    .replace(/\|?(?:\s*:?-{3,}:?\s*\|)+(?:\s*:?-{3,}:?)?/g, " ")
    .replace(/(^|\s)\|+(?=\s|$)/g, "$1")
    .replace(/\*{2,}|`+/g, "")
    .replace(/(?<![\p{L}\p{N}*])\*(\S|\S[^*\n]*?\S)\*(?![\p{L}\p{N}*])/gu, "$1")
    // «_» of emphasis goes; inside a code (SNIP_2) it stays
    .replace(/(^|[^\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "$1");
  return plain.replace(/\s+/g, " ").trim();
}
