/**
 * Оформление текста записи без модели: абзацы, списки, пробелы, минус и тире, заголовки, таблицы. Шаг в шаг
 * то же делает amemo/textform.py, там и сказано, зачем каждое правило; примеры для обоих —
 * textFormSamples.json. Пишет служба, а страница по tidy видит, есть ли что поправить.
 */
type Kind = "empty" | "code" | "math" | "closed" | "quote" | "table" | "head" | "rule" | "item" | "para";
type Block = { kind: Kind; lines: string[] };

const LETTER = "A-Za-zА-Яа-яЁё";
const UNITS = [
  "мкм|мм|см|дм|км|м|кг|мг|кН|кПа|МПа|ГПа|Па|кВт|МВт|Вт|кВ|мВ|мА|Ом|кГц|Гц|дБА|дБ|мин|руб",
  "µm|mm|cm|dm|km|m|kg|mg|kN|kPa|MPa|GPa|Pa|kW|MW|kV|mV|mA|kHz|Hz|dBA|dB|min|°C|°С|°F|°|%|‰|₽|€",
].join("|");
const DEGREES = "°C|°С|°F|К|K"; // вторые из °C и K — кириллицей и латиницей
const SPACES = "\t\u00a0\u202f\u2009\u200a\u2007"; // становятся обычным пробелом
const HIDDEN = "\ufeff\u00ad\u200b\u2060"; // уходят
const HELD = "\ue000"; // на месте закрытого куска строки
const SIGNS = new Set(`-–−*#|•▪●◦‣· \n${SPACES}${HIDDEN}`); // только их правка ставит и убирает

// закрытые куски строки: код, формула, ссылки, адреса, теги HTML, %%заметка%%, слова в кавычках, пути, почта
const ZONE = new RegExp(
  [
    /`+[^`\n]*`+|\$[^$\n]+\$|!?\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)/,
    /(?:https?:\/\/|www\.)[^ \t\n]+|<[^>\n]*>|%%[^\n]*?%%|«[^»\n]*»|“[^”\n]*”|"[^"\n]*"/,
    /(?<![0-9A-Za-zА-Яа-яЁё])[A-Za-z]:\\[^ \t\n]*|\\\\[^ \t\n]+/,
    /[^ \t\n@]{1,64}@[^ \t\n@]{1,255}\.[^ \t\n@]+|~?\/[^ \t\n/]+\/[^ \t\n]*/,
  ]
    .map((part) => part.source)
    .join("|"),
  "gu",
);
const CODE = new RegExp(`[0-9${LETTER}]+(?:[-‐-—−./][0-9${LETTER}]+)+`, "gu");
const RUN = new RegExp(`[0-9${LETTER}]+`, "gu");
const FENCE = /^ *(`{3,}(?![^\n]*`)|~{3,})/u;
const HELD_CODE = /(?:^|\n) *(?:[-*+]|[0-9]{1,9}[.)]) +(?:`{3}|~{3})/u;
const HEAD = /^ {0,3}#{1,6} /u;
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/u;
const ITEM = /^ *(?:[-*+]|[0-9]{1,9}[.)]) +(?:\[[ xX]\] +)?(?=[^ ])/u;
const LATE = /^ *(?!1[.)])[0-9]/u;
const COLUMNS = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/u;
const BULLET = /^( *)(?:[•▪●◦‣] *|· +)(?=[^ ])/u;
const DASHED = /^( *)[–—] +(?=[a-zа-яё])/u;
const BOLD = new RegExp(`^\\*\\*([${LETTER}][^*\\n]{0,59})\\*\\*(:?)$`, "u");
const POINT = /(?:^|(?<= ))([0-9]{1,2})\) (?=[^ 0-9])/gu;
const LEAD = new RegExp(`(?::|[0-9${LETTER}»)]{3}\\.)$`, "u");
const NUMBER = "[0-9]+(?:[.,][0-9]+)?";
const PLACE = `(^|[(=<>±] ?|\\| *|(?<![${LETTER}])(?:[Оо]т|[Дд]о|[Мм]инус) )`;
const near = (units: string) =>
  `(?=(?: ?(?:до|и|to|and|…) ?[-−+]?${NUMBER})* ?(?:${units})(?![${LETTER}0-9]))`;
const MINUS = new RegExp(`${PLACE}-(${NUMBER})${near(UNITS)}`, "gu");
const LEVEL = new RegExp(`${PLACE}-([0-9]+,[0-9]{3})(?![0-9]|[.,][0-9])`, "gu");
const COLD = new RegExp(`(^|[ (…|=<>±])-(${NUMBER})${near(DEGREES)}`, "gu");
const DOUBLE = /([^ ]) {2,}(?=[^ ])/gu;
const BEFORE = /([А-Яа-яЁё»)]) +([,;!?.])(?= |$)/gu;
const DASH = /([^ ]) --? (?=[А-Яа-яЁё])/gu;
const LITERAL = /\\n(?=(?:[-*+]|[0-9]{1,3}[.)]) )/gu;
const PASSES = 4;
const LONGEST = 200_000; // знаков в тексте и в строке; больше — не трогаем
const WIDEST = 20_000;
const PAIRED = ["**", "*", "~~", "==", "_", '"'];
const ASIDE = new Set<Kind>(["empty", "code", "closed", "math", "quote"]);
const APART = new Set<Kind>(["head", "table", "code", "math", "rule"]);
const QUIET = new Set<Kind>(["empty", "head", "rule", "closed"]);

function rstrip(s: string, chars = " "): string {
  let end = s.length;
  while (end && chars.includes(s.charAt(end - 1))) end -= 1;
  return s.slice(0, end);
}

function strip(s: string, chars = " "): string {
  const own = rstrip(s, chars);
  let start = 0;
  while (start < own.length && chars.includes(own.charAt(start))) start += 1;
  return own.slice(start);
}

/** Знаки считаются как в службе, по code points. */
const longer = (s: string, most: number) => s.length > most && Array.from(s).length > most;

function mask(s: string): [string, string[]] {
  const held: string[] = [];
  const text = s.replace(ZONE, (zone) => {
    held.push(zone);
    return HELD;
  });
  return [text, held];
}

const unmask = (s: string, held: readonly string[]) =>
  s.split(HELD).reduce((out, part, i) => out + (held[i - 1] ?? "") + part);

function sign(all: string, place: string, number: string, at: number, whole: string): string {
  const before = rstrip(whole.slice(0, at));
  // «10 -5 °C» — не знак числа
  if (place === " " && before && `0123456789${HELD}`.includes(before.slice(-1))) return all;
  return `${place}−${number}`;
}

/** Знаки внутри одной строки; начало пункта и заголовка не тронуто. */
function line(s: string, table = false): string {
  const start = (ITEM.exec(s) ?? /^ *(?:#{1,6} +)?/u.exec(s))?.[0].length ?? 0;
  const [masked, held] = mask(s.slice(start));
  let text = masked;
  if (!table) {
    text = text.replace(DOUBLE, "$1 ").replace(BEFORE, "$1$2");
    if (!text.includes("=")) text = text.replace(DASH, "$1 – "); // «Lmax - Lmin = 5» — вычитание
  }
  text = text.replace(MINUS, sign).replace(LEVEL, sign).replace(COLD, sign);
  return s.slice(0, start) + unmask(text, held);
}

/** «Порядок: 1) …; 2) …; 3) …» → вступление и пункты; меньше трёх, не подряд или в скобках — null. */
function points(s: string): string[] | null {
  const [text, held] = mask(s);
  const found = [...text.matchAll(POINT)];
  if (found.length < 3 || found.some((m, i) => Number(m[1]) !== i + 1)) return null;
  const starts = found.map((m) => m.index ?? 0);
  const marks = new Set(found.map((m) => (m.index ?? 0) + (m[1] ?? "").length));
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const at = starts.indexOf(i);
    if (at >= 0) {
      const before = rstrip(text.slice(0, i));
      if (depth || !(at ? /[;,.]$/u : LEAD).test(before)) return null;
    }
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")" && !marks.has(i)) depth = Math.max(0, depth - 1);
  }
  const cut = [0, ...starts].map((from, i) => rstrip(text.slice(from, starts[i])));
  if (cut.some((piece) => PAIRED.some((mark) => piece.split(mark).length % 2 === 0))) return null;
  return unmask(cut.join("\n"), held).split("\n");
}

/** Строка закрывает блок кода, который открыла fence. */
function closes(s: string, fence: string): boolean {
  const own = rstrip(s).replace(/^[ \t]+/u, "");
  return own.length >= fence.length && own === fence.charAt(0).repeat(own.length);
}

function blocks(text: string): Block[] {
  const lines = text.split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const s = lines[i] ?? "";
    const t = strip(s);
    const last = out.at(-1);
    const was = last?.kind ?? "empty";
    const fence = FENCE.exec(s)?.[1];
    let kind: Kind = "para";
    let j = i + 1;
    const next = lines[j] ?? "";
    const until = (test: (x: string) => boolean) => {
      while (j < lines.length && !test(lines[j] ?? "")) j += 1;
      j = Math.min(j + 1, lines.length);
    };
    const during = (test: (x: string) => boolean) => {
      while (j < lines.length && test(lines[j] ?? "")) j += 1;
    };
    if (!t) kind = "empty";
    else if (fence) {
      kind = "code";
      until((x) => closes(x, fence));
    } else if (t.startsWith("$$")) {
      kind = "math";
      if (t.length < 5 || !t.endsWith("$$")) until((x) => rstrip(x).endsWith("$$"));
    } else if (t.startsWith("%%") && t.split("%%").length === 2) {
      kind = "closed";
      until((x) => x.includes("%%"));
    } else if (s.includes("<private>") && !s.includes("</private>")) {
      kind = "closed";
      until((x) => x.includes("</private>"));
    } else if (/^ {0,3}>/u.test(s) || (was === "empty" && /^ {0,3}<[A-Za-z/!]/u.test(s))) {
      kind = t.startsWith(">") ? "quote" : "closed";
      during((x) => strip(x) !== "");
    } else if (s.startsWith("    ") && was === "empty" && !out.slice(-2).some((b) => b.kind === "item")) {
      kind = "closed";
      during((x) => x.startsWith("    "));
    } else if (
      s.includes("|") &&
      ((t.length > 2 && t.startsWith("|") && t.endsWith("|")) || (next.includes("|") && COLUMNS.test(next)))
    ) {
      during((x) => x.includes("|"));
      if (j - i > 1) kind = "table";
    } else if (HEAD.test(s)) kind = "head";
    else if (RULE.test(s) && was !== "para") kind = "rule";
    else if (ITEM.test(s) && !(was === "para" && LATE.test(s))) kind = "item";
    else if (last && (was === "para" || was === "item")) {
      last.lines.push(s);
      i = j;
      continue;
    }
    out.push({ kind, lines: lines.slice(i, j) });
    i = j;
  }
  return out;
}

/** Таблица без строки «|---|» её получает: иначе она не таблица. */
function table(rows: string[]): string[] {
  const framed = rows.every((r) => strip(r).startsWith("|") && strip(r).endsWith("|"));
  if (!framed || rows.some((r) => COLUMNS.test(r))) return rows;
  const bars = new Set(rows.map((r) => mask(r)[0].replaceAll("\\|", "").split("|").length - 1));
  const [count = 0] = bars;
  if (bars.size !== 1 || count < 3) return rows;
  return [...rows.slice(0, 1), `|${"---|".repeat(count - 1)}`, ...rows.slice(1)];
}

function paragraph(lines: string[], titled: boolean, after: Block[]): Block[] {
  const dashes = lines.filter((s) => DASHED.test(s)).length >= 2; // одна строка с тире — не список
  if (dashes || lines.some((s) => BULLET.test(s))) {
    const out: Block[] = [];
    for (const s of lines) {
      const bullet = s.replace(BULLET, "$1- ");
      const item = dashes && bullet === s ? s.replace(DASHED, "$1- ") : bullet;
      const last = out.at(-1);
      if (item !== s) out.push({ kind: "item", lines: [line(item)] });
      else if (last) last.lines.push(line(s));
      else out.push({ kind: "para", lines: [line(s)] });
    }
    return out;
  }
  const [first = "", ...rest] = lines;
  const bold = BOLD.exec(first);
  const title = strip(bold?.[1] ?? "");
  const above = rest.length > 0 || after.some((b) => !QUIET.has(b.kind));
  if (bold && !titled && above && /[^.!?;,]$/u.test(title)) {
    const head: Block = { kind: "head", lines: [`## ${title}${bold[2] ?? ""}`] };
    return rest.length ? [head, { kind: "para", lines: rest.map((s) => line(s)) }] : [head];
  }
  const cut = rest.length || first.startsWith(" ") ? null : points(first);
  if (!cut) return [{ kind: "para", lines: lines.map((s) => line(s)) }];
  return cut.map((s, i): Block => ({ kind: i ? "item" : "para", lines: [line(s)] }));
}

function once(text: string): string {
  const all = blocks(text);
  const titled = all.some((b) => b.kind === "head");
  const done = all.flatMap(({ kind, lines }, at): Block[] => {
    if (ASIDE.has(kind)) return [{ kind, lines }];
    const flows = kind === "para" || kind === "item";
    const own = lines.map((s, i) => {
      const hard = flows && i < lines.length - 1 && s.endsWith("  "); // два пробела — перенос строки
      return rstrip(s) + (hard ? "  " : "");
    });
    if (kind === "para") return paragraph(own, titled, all.slice(at + 1, at + 3));
    const shown = kind === "table" ? table(own) : own;
    return [{ kind, lines: shown.map((s) => line(s, kind === "table")) }];
  });
  const out: string[] = [];
  let before: Kind | null = null;
  let gap = false;
  for (const { kind, lines } of done) {
    if (kind === "empty") {
      gap = true;
      continue;
    }
    const opens = (kind === "quote" && before !== "quote") || (kind === "item" && before === "para");
    if (before && (gap || opens || APART.has(kind) || APART.has(before))) out.push("");
    for (const s of lines) out.push(s);
    before = kind;
    gap = false;
  }
  return out.join("\n");
}

/** Отступ — уровень списка: табуляция в нём — до следующих четырёх знаков. */
function indent(s: string): string {
  const lead = /^[\t ]*/u.exec(s)?.[0] ?? "";
  let own = "";
  for (const c of lead) own += c === "\t" ? " ".repeat(4 - (own.length % 4)) : c;
  return own + s.slice(lead.length);
}

const visible = (c: string) => (SPACES.includes(c) ? " " : HIDDEN.includes(c) ? "" : c);

/** Те же строки без невидимых знаков; «\n\n» буквами — перевод строки, если других нет. */
function plain(text: string): string {
  let all = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (all.includes("\\n\\n") && !strip(all, " \n").includes("\n")) {
    const [shown, held] = mask(all); // не в коде и не в пути
    const broken = shown.replaceAll("\\n\\n", "\n\n").replace(LITERAL, "\n");
    all = unmask(shown.includes("\\n\\n") ? broken : shown, held);
  }
  let closed = "";
  const lines = all.split("\n").map((s) => {
    if (closed) {
      if (closes(s, closed)) closed = "";
      return s;
    }
    const own = indent(s);
    closed = FENCE.exec(own)?.[1] ?? "";
    if (closed) return own;
    const [shown, held] = mask(own);
    return unmask(Array.from(shown, visible).join(""), held);
  });
  return lines.join("\n");
}

/** Буквы по порядку, обозначения и сами слова. */
const words = (text: string) =>
  JSON.stringify([
    Array.from(text)
      .filter((c) => !SIGNS.has(c))
      .join(""),
    text.match(CODE),
    text.match(RUN),
  ]);

/**
 * Текст с поправленным оформлением: слова, числа и обозначения те же, второй прогон ничего не меняет. Не так
 * — текст возвращается буква в букву.
 */
export function tidy(text: string): string {
  if (text.includes(HELD) || longer(text, LONGEST) || HELD_CODE.test(text)) return text;
  if (text.split("\n").some((s) => longer(s, WIDEST))) return text;
  const first = plain(text);
  let out = first;
  for (let n = 0; n < PASSES; n += 1) {
    const next = once(plain(out));
    if (next === out) return words(out) === words(first) ? out : text;
    out = next;
  }
  return text;
}

/** Тело записи с поправленным оформлением её текста, как tidied() службы; null — править нечего. */
export function tidied(payload: Record<string, unknown>): Record<string, unknown> | null {
  const out = { ...payload };
  let changed = false;
  for (const field of ["body", "description"]) {
    const slots = payload[field];
    if (!slots || typeof slots !== "object") continue;
    for (const [slot, text] of Object.entries(slots)) {
      const next = typeof text === "string" ? tidy(text) || text : text;
      if (next === text) continue;
      out[field] = { ...(out[field] as object), [slot]: next };
      changed = true;
    }
  }
  return changed ? out : null;
}
