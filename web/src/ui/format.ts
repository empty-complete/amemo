import type { TFunction } from "i18next";
import type { components } from "../api/schema";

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
  return `${new Intl.NumberFormat(en ? "en" : "ru", { maximumFractionDigits: i ? 1 : 0 }).format(n)} ${units[i]}`;
}

export function formatDate(at: string, lang = "ru", withTime = false) {
  return new Intl.DateTimeFormat(lang.startsWith("en") ? "en" : "ru", {
    day: "numeric",
    month: "long",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(new Date(at));
}

export function formatTime(at: string, lang = "ru") {
  return new Intl.DateTimeFormat(lang.startsWith("en") ? "en" : "ru", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));
}

type Person = { uid: string; name?: string | null } | null | undefined;

export function creditName(credit: components["schemas"]["RevisionCredit"] | undefined, t: TFunction) {
  const writer = credit?.writer;
  if (!writer) return t("search.authorUnknown");
  if (writer.startsWith("person:")) return credit?.person?.name || writer.slice(7);
  if (!writer.startsWith("model:")) return t("search.authorUnknown");
  const id = credit?.role ?? (writer === KEEPER_AGENT ? "catalyst" : null);
  const role = id
    ? t(`search.writerRole.${id}`, { defaultValue: t("search.authorAgent") })
    : t("search.authorAgent");
  return [role, credit?.observed_model, credit?.effort].filter(Boolean).join(" · ");
}

/** Внутреннее имя агента Каталиста (authorship.KEEPER_AGENT службы). */
export const KEEPER_AGENT = "model:keeper";

/** «person:anna» → «anna», «model:extractor» → «extractor (модель)». person — человек ревизии или события (поле
 * person ответа): у человека — его имя для показа, у модели — для кого она писала: «extractor · для Анна». */
export function agentName(agent: string | null | undefined, lang = "ru", person?: Person) {
  if (!agent) return "";
  // единственное место имени Каталиста: внутреннее имя агента model:keeper не меняется
  if (agent === KEEPER_AGENT) return lang.startsWith("en") ? "Catalyst" : "Каталист";
  const [kind, name] = agent.split(":", 2);
  const shown = person?.name?.trim();
  if (kind === "model") {
    if (shown) return `${name} · ${lang.startsWith("en") ? "for" : "для"} ${shown}`;
    return `${name} (${lang.startsWith("en") ? "model" : "модель"})`;
  }
  return shown || (name ?? agent);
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
