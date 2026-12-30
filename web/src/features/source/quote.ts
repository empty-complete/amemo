// Поиск цитаты в спанах слоя текста (pdf.js) или абзацах: нормализация, переносы, кавычки, минусы.

const DASHES = /[−–—‐‑]/g;
const QUOTES = /[«»„“”‟"]/g;
const MARK = /\p{M}/u;

/** Нормализация для сравнения: NFKC, единые минусы и кавычки, без переносов, пробелы схлопнуты, нижний регистр. */
export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/-\s*\n\s*/g, "")
    .replace(DASHES, "-")
    .replace(QUOTES, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export interface Pos {
  span: number;
  offset: number;
}

/** Склейка спанов с картой «символ склейки → (спан, смещение в исходном спане)». */
function joined(spans: string[], breaks?: Set<number>) {
  const chars: string[] = [];
  const map: (Pos & { end: number })[] = [];
  let prevSpace = true;
  spans.forEach((raw, span) => {
    const gap = !breaks || breaks.has(span);
    let hyphenated = false;
    for (let i = 0, end = 0; i < raw.length; i = end) {
      end = i + 1;
      // «й» of two signs, as a PDF or a file from macOS has it, is one letter of the quote
      while (end < raw.length && MARK.test(raw[end] as string)) end += 1;
      let c = raw.slice(i, end).normalize("NFKC");
      if (c === "-" || DASHES.test(c)) {
        DASHES.lastIndex = 0;
        // перенос: «погреш-» в конце спана и продолжение в следующем
        if (
          gap &&
          i === raw.length - 1 &&
          span < spans.length - 1 &&
          /[\p{L}\p{M}]/u.test(raw[i - 1] ?? "")
        ) {
          hyphenated = true;
          continue;
        }
        c = "-";
      }
      DASHES.lastIndex = 0;
      if (QUOTES.test(c)) c = '"';
      QUOTES.lastIndex = 0;
      if (/\s/.test(c)) {
        if (prevSpace) continue;
        c = " ";
        prevSpace = true;
      } else prevSpace = false;
      for (const ch of c.toLowerCase()) {
        chars.push(ch);
        map.push({ span, offset: i, end });
      }
    }
    if (gap && !prevSpace && !hyphenated) {
      chars.push(" ");
      map.push({ span, offset: raw.length, end: raw.length });
      prevSpace = true;
    }
  });
  return { text: chars.join(""), map };
}

/** Начало и конец (конец не включительно) цитаты по спанам; null — не найдена. */
export function findQuote(spans: string[], quote: string | string[], breaks?: Set<number>, anchor?: Pos) {
  const candidates = (Array.isArray(quote) ? quote : [quote]).map(normalize).filter(Boolean);
  if (!candidates.length) return null;
  const { text, map } = joined(spans, breaks);
  for (const q of new Set(candidates)) {
    let at = text.indexOf(q);
    if (at < 0) continue;
    if (anchor) {
      // В выборе PDF ищем возле начала диапазона. После правки до четверти исходной
      // цитаты начало может сдвинуться максимум на треть оставшейся длины.
      const start = map.findIndex(
        (p) => p.span > anchor.span || (p.span === anchor.span && p.offset >= anchor.offset),
      );
      if (start < 0) continue;
      const left = text.lastIndexOf(q, start);
      const right = text.indexOf(q, start);
      at = right < 0 || (left >= 0 && start - left < right - start) ? left : right;
      if (Math.abs(at - start) > Math.max(1, Math.ceil(q.length / 3))) continue;
    }
    const first = map[at];
    const last = map[at + q.length - 1];
    if (!first || !last) continue;
    return {
      start: { span: first.span, offset: first.offset },
      end: { span: last.span, offset: last.end },
    };
  }
  return null;
}
