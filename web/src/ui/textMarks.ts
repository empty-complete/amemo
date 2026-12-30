// Знаки текста записи, которых нет в самом Markdown, — в одном месте: страница, правка и строки предпросмотра
// читают их одинаково.
import { i18n } from "../app/i18n";

/** [[внутри]]: одна строка, без новой скобки внутри. */
export const WIKI = /\[\[((?:(?!\]\])[^[\n])+)\]\]/g;

/** [[куда|слова]]; в таблице перед чертой стоит «\». Без слов человек видит то, что написано. from и till —
 * место показанных слов внутри скобок. */
export function wikiParts(inside: string) {
  const bar = /\\?\|/.exec(inside);
  const after = bar ? bar.index + bar[0].length : 0;
  const to = inside.slice(0, bar?.index).trim();
  const rest = bar ? inside.slice(after) : "";
  const words = rest.replace(/\\\|/g, "|").trim();
  if (words) return { to: to || words, words, from: after, till: inside.length };
  return { to, words: to, from: 0, till: bar?.index ?? inside.length };
}

/** Адрес записи, если ссылка ведёт на неё прямо, а не по названию. */
export const wikiRef = (to: string) => /^(?:atm|ent):[^\s#|]+/.exec(to)?.[0] ?? null;

/** По каким названиям искать запись: сначала всё целиком («Болт #8»), потом без части после «#». */
export function wikiTitles(to: string): string[] {
  const title = to.split("#")[0]?.trim();
  return title && title !== to ? [to, title] : [to];
}

/** Ссылки текста, которые ведут по названию. */
export const namedLinks = (text: string) =>
  [...text.matchAll(WIKI)].map((m) => wikiParts(m[1] ?? "").to).filter((to) => to && !wikiRef(to));

/** ==слова==: снаружи знаков нет ни буквы, ни цифры, изнутри — пробела: «x==1 и y==2» остаётся как есть. */
export const MARKED = /(?<![\p{L}\p{N}=])==(?![\s=])((?:.|\n(?!\s*\n))*?)(?<![\s=])==(?![\p{L}\p{N}=])/gu;

export type CalloutLook = "note" | "tip" | "warning" | "danger" | "quote";
/** Имена Obsidian: через пробел — имена одного слова, первое из них — ключ text.callout. */
const CALLOUTS: Record<CalloutLook, string[]> = {
  note: ["note", "info", "todo", "example", "abstract summary tldr", "question help faq", "important"],
  tip: ["tip hint", "success check done"],
  warning: ["warning caution attention"],
  danger: ["danger", "error bug", "failure fail missing"],
  quote: ["quote cite"],
};
const NAMES = new Map(
  (Object.keys(CALLOUTS) as CalloutLook[]).flatMap((look) =>
    CALLOUTS[look].flatMap((group) => {
      const names = group.split(" ");
      return names.map((name) => [name, { look, key: names[0] ?? name }] as const);
    }),
  ),
);

/** Первая строка выноски: «[!имя] Заголовок», «-» — свёрнута, «+» — сворачивается. lead — слова на месте
 * знака: слово вида, когда заголовка нет, и незнакомое имя всегда — его написал человек. title стоит в строке
 * с места mark. */
export function parseCallout(line: string) {
  const [, typed = "", fold = "", title = ""] = /^\[!([^[\]\n]+)\]([+-]?)[ \t]*(.*)$/.exec(line) ?? [];
  const name = typed.trim();
  if (!name) return null;
  const known = NAMES.get(name.toLowerCase());
  const word = known ? i18n.t(`text.callout.${known.key}`) : name.charAt(0).toUpperCase() + name.slice(1);
  const lead = !title ? word : known ? "" : `${word} · `;
  return { look: known?.look ?? ("note" as const), fold, lead, title, mark: line.length - title.length };
}

/** Написанные слова нарисованного куска: слово выноски без заголовка (data-drawn) и вторую, невидимую копию формулы
 * страница добавила сама. */
export function writtenWords(piece: DocumentFragment | HTMLElement) {
  for (const added of piece.querySelectorAll("[data-drawn], .katex-mathml")) added.remove();
  return piece.textContent ?? "";
}

/** Написанные слова выделенного: их ищут в тексте записи и в файле. */
export function selectedWords(range: Range) {
  const place = range.commonAncestorContainer;
  const box = place instanceof Element ? place : place.parentElement;
  return box?.closest("[data-drawn]") ? "" : writtenWords(range.cloneContents());
}

/** Единицы, которые стоят в одной строке со своим числом. */
export const UNITS = (
  "мкм мм см дм км м кг мг кН кПа МПа ГПа Па кВт МВт Вт кВ мВ мА Ом кГц Гц дБА дБ мин руб " +
  "µm mm cm dm km m kg mg kN kPa MPa GPa Pa kW MW kV mV mA kHz Hz dBA dB min °C °С °F ° % ‰ ₽ €"
).split(" ");
const SPACE = "[ \\u00a0\\u202f]";
const THOUSANDS = `\\d{1,3}(?:${SPACE}\\d{3}){1,4}(?!\\d)`;
const DECIMALS = "(?:[.,]\\d+)?";
/** «42 м», «−5 °C», «1 860»: число не отрывается от единицы и тысячи — друг от друга. */
export const MEASURE = new RegExp(
  `(?<![\\p{L}\\p{N}.,])[-−–]?(?:` +
    `(?:${THOUSANDS}|\\d+)${DECIMALS}${SPACE}(?:${UNITS.join("|")})(?![A-Za-zА-Яа-яЁё0-9])|` +
    `${THOUSANDS}${DECIMALS})`,
  "gu",
);

/** Только при показе названия. Длина строки и места найденных букв не меняются. */
export const drawTitle = (title: string) => title.replace(MEASURE, (m) => m.replaceAll(" ", "\u00a0"));
