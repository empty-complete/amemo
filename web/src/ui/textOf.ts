// Один текст у записи — как amemo/search.py службы (whole_text, main_text, one_text): body; нет его — description
// (старое место того же текста); оба и разные — body, затем description.
import { i18n } from "../app/i18n";
import { hasText, LANGS, type Lang, type LangString, pickText, slotOf } from "./lang";

export type TextField = "body" | "description";
/** Кусок текста и его место в поле записи: skip — сколько знаков (code points) поля стоит перед ним. */
export type TextPiece = { field: TextField; slot: Lang | null; skip: number; text: string };

type Texts = {
  kind?: unknown;
  label?: LangString | string | null;
  summary_plain?: LangString | string | null;
  body?: LangString | string | null;
  description?: LangString | string | null;
};
const texts = (payload: unknown): Texts => (payload && typeof payload === "object" ? (payload as Texts) : {});

/** Виды, чей шаблон сам называет description: у отклонения это «решили» рядом с «что не так», два разных поля. */
const OWN_DESCRIPTION = new Set(["deviation"]);
export const ownDescription = (payload: unknown) => OWN_DESCRIPTION.has(String(texts(payload).kind ?? ""));

const BREAK = /\n(?:[^\S\n]*\n)+/;
// правка оформления меняет вид тире, убирает невидимые знаки и пробел перед запятой, а не слова (textForm.ts)
const DASHES = /[-–—−]+/g;
const LOOSE = /[\ufeff\u00ad\u200b\u2060]|(?<!\s)\s+(?=[,;!?.](?:\s|$))/g;
const plain = (s: string) =>
  s.replace(/…$/, "").replace(LOOSE, "").replace(DASHES, "-").replace(/\s+/g, " ").trim().replace(/\.$/, "");
const paragraphs = (s: string) => s.trim().split(BREAK).map(plain);

/** The same words, whatever the layout and the last dot: a text that repeats another is shown once. */
export const sameText = (a: string, b: string) => plain(a) === plain(b);

/** Все абзацы part уже стоят в тексте подряд. */
function holds(text: string, part: string): boolean {
  const whole = paragraphs(text);
  const own = paragraphs(part);
  return whole.some((_, i) => own.every((p, k) => whole[i + k] === p));
}

const filled = (s: string) => (s.trim() ? s : "");

/** Слова записи по кускам, ничего не пропуская: так их держит правка. */
export function wholePieces(payload: unknown, lang?: string | null): TextPiece[] {
  const p = texts(payload);
  const piece = (field: TextField): TextPiece[] => {
    const value = p[field];
    const text = filled(pickText(value, lang));
    const slot = typeof value === "string" ? null : slotOf(value, lang);
    return text ? [{ field, slot, skip: 0, text }] : [];
  };
  const [body] = piece("body");
  const [other] = piece("description");
  if (!body) return other ? [other] : [];
  if (!other) return [body];
  if (ownDescription(p)) return [body, other];
  if (holds(body.text, other.text)) return [body];
  return holds(other.text, body.text) ? [other] : [body, other];
}

const join = (pieces: readonly TextPiece[]) => pieces.map((x) => x.text).join("\n\n");
export const wholeText = (payload: unknown, lang?: string | null) => join(wholePieces(payload, lang));

/** Текст для чтения под названием по кускам: первый абзац, который повторяет название, не показан второй раз. */
export function textPieces(payload: unknown, lang?: string | null): TextPiece[] {
  const [first, ...rest] = wholePieces(payload, lang);
  if (!first) return [];
  const title = pickText(texts(payload).label, lang);
  const from = first.text.length - first.text.trimStart().length;
  const gap = BREAK.exec(first.text.slice(from));
  const end = gap ? from + gap.index : first.text.length;
  if (!title.trim() || !sameText(first.text.slice(from, end), title)) return [first, ...rest];
  const start = gap ? end + gap[0].length : end;
  const text = first.text.slice(start);
  const skip = Array.from(first.text.slice(0, start)).length;
  return filled(text) ? [{ ...first, skip, text }, ...rest] : rest;
}

// начало списка, таблицы, цитаты: такой текст стоит с новой строки
const BLOCK = /^\s*(?:[#>|`$]|[-*+]\s|\d+[.)]\s)/;
const NAME = { body: "teamwork.deviation.failed", description: "teamwork.deviation.decided" } as const;

/**
 * Текст записи — один ответ на вопрос «что в ней написано» для страницы, карты, карточек и копии. Поля вида со своим
 * description названы и в нём: «Что не так: …», «Решили: …»; их места в записи — у textPieces.
 */
export function textOf(payload: unknown, lang?: string | null): string {
  if (!ownDescription(payload)) return join(textPieces(payload, lang));
  return wholePieces(payload, lang)
    .map(({ field, text }) => {
      const name = i18n.t(NAME[field], lang ? { lng: lang } : {});
      return `${name}:${BLOCK.test(text) ? "\n\n" : " "}${text.trim()}`;
    })
    .join("\n\n");
}

/** «Суть» — только summary_plain, и её нет, когда она повторяет название или сам текст. */
export function summaryOf(payload: unknown, lang?: string | null): string {
  const p = texts(payload);
  const summary = pickText(p.summary_plain, lang);
  return [p.label, p.body, p.description].some((x) => sameText(pickText(x, lang), summary)) ? "" : summary;
}

/** The short text a record was given beside its body: the first paragraph, unless a paragraph says it already. */
export function leadOf(payload: unknown, lang?: string | null): string {
  const lead = summaryOf(payload, lang);
  const said = wholeText(payload, lang).split(/\n\s*\n/);
  return said.some((x) => sameText(x, lead)) ? "" : lead;
}

type Range = { start: number; end: number; quote: string };
export type TextPlace = Range & { field: TextField; language: Lang };

/** Место выделенного в показанном тексте — в поле записи; null — выделение задело оба поля. */
export function placeOf(pieces: readonly TextPiece[], range: Range): TextPlace | null {
  let at = 0;
  for (const x of pieces) {
    const size = Array.from(x.text).length;
    if (x.slot && range.start >= at && range.end <= at + size)
      return {
        field: x.field,
        language: x.slot,
        start: range.start - at + x.skip,
        end: range.end - at + x.skip,
        quote: range.quote,
      };
    at += size + 2;
  }
  return null;
}

/**
 * Тело записи, у которой слова из description перешли в body, как их видел читатель на каждом языке: с него начинается
 * правка человека, description в ней больше нет. Для пустого body текст записи остаётся буква в букву тем же, поэтому
 * места цитат связей и частей не сдвигаются. Вид со своим description — как есть.
 */
export function oneText<T>(payload: T): T {
  const p = texts(payload);
  const { description, ...rest } = p;
  if (ownDescription(p) || typeof description !== "object" || !hasText(description)) return payload;
  const body: LangString = {};
  for (const value of [p.body, description])
    for (const slot of LANGS) {
      if (body[slot] !== undefined || !value || typeof value !== "object" || !value[slot]?.trim()) continue;
      const text = wholeText(p, slot);
      if (!Object.values(body).includes(text)) body[slot] = text;
    }
  const out: unknown = { ...rest, body };
  return out as T;
}

/**
 * «Решили» уходит в текст, когда у нового вида его нет. said — его слова по языкам, пусто — стёрты. Каждый язык идёт к
 * тексту на нём, а без такого текста — к показанному (shown), где его видно сразу. Что там уже стоит, не повторяется.
 */
export function withDecision(body: LangString, said: LangString, shown: Lang): LangString {
  const out: LangString = {};
  const own = (x: Lang) => x === shown || !!body[x]?.trim();
  const add = (x: Lang, description: string | undefined) => {
    const text = wholeText({ body: out[x] ?? body[x], description });
    if (text) out[x] = text;
  };
  for (const x of LANGS) if (own(x)) add(x, said[x] ?? pickText(said, x));
  for (const x of LANGS) if (!own(x)) add(shown, said[x]);
  return out;
}
