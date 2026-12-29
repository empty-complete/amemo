// What changed between two texts, one comparison for reading a version, joining and «Проверка». Paragraphs are paired
// first, then words, numbers, links and signs inside a pair. Nothing here draws: the pieces of the first text are
// «same» and «del», those of the second one «same» and «add».

export type Op = "same" | "del" | "add";
export interface Piece {
  text: string;
  op: Op;
}

/** Cells of the table of a comparison: over it a passage is replaced as a whole, so the browser stays responsive. */
const CELLS = 400_000;

/** The longest common row of two rows: pairs of equal places. weight — how much a pair counts, 0 — no pair. */
function common(n: number, m: number, weight: (i: number, j: number) => number): [number, number][] {
  const stride = m + 1;
  const table = new Uint32Array((n + 1) * stride);
  const at = (i: number, j: number) => table[i * stride + j] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const w = weight(i, j);
      table[i * stride + j] = Math.max(at(i + 1, j), at(i, j + 1), w && w + at(i + 1, j + 1));
    }
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const w = weight(i, j);
    if (w && at(i, j) === w + at(i + 1, j + 1)) out.push([i++, j++]);
    else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  return out;
}

/** The equal places at both ends of two rows: [from the start, from the end]. */
function ends<T>(x: T[], y: T[], same: (a: T, b: T) => boolean): [number, number] {
  const n = Math.min(x.length, y.length);
  let start = 0;
  let end = 0;
  while (start < n && same(x[start] as T, y[start] as T)) start++;
  while (end < n - start && same(x[x.length - 1 - end] as T, y[y.length - 1 - end] as T)) end++;
  return [start, end];
}

/** Two rows of tokens as pieces; what was removed stands before what was added in its place. */
function pieces(x: string[], y: string[], weight: (token: string) => number): Piece[] {
  const [start, end] = ends(x, y, (a, b) => a === b);
  const old = x.slice(start, x.length - end);
  const next = y.slice(start, y.length - end);
  const out: Piece[] = [];
  const push = (text: string, op: Op) => {
    const last = out[out.length - 1];
    if (!text) return;
    if (last?.op === op) last.text += text;
    else out.push({ text, op });
  };
  push(x.slice(0, start).join(""), "same");
  const small = (old.length + 1) * (next.length + 1) <= CELLS;
  const pairs = small
    ? common(old.length, next.length, (i, j) => (old[i] === next[j] ? weight(old[i] as string) : 0))
    : [];
  let i = 0;
  let j = 0;
  for (const [a, b] of [...pairs, [old.length, next.length] as const]) {
    push(old.slice(i, a).join(""), "del");
    push(next.slice(j, b).join(""), "add");
    push(old[a] ?? "", "same");
    i = a + 1;
    j = b + 1;
  }
  push(x.slice(x.length - end).join(""), "same");
  return out;
}

/** The smallest change of a text, word by word: what goes into a text others write in at the same time (live). */
export const wordDiff = (a: string, b: string): Piece[] => {
  const tokens = (s: string) => s.match(/\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? [];
  return pieces(tokens(a), tokens(b), () => 1);
};

/** What is one thing for a reader: a link, code, a formula, bold words, a number with its comma, a word, a sign. */
const UNIT = new RegExp(
  [
    /!?\[\[[^[\]\n]+\]\]/u,
    /!?\[[^\]\n]*\]\([^)\s]+\)/u,
    /`[^`\n]+`/u,
    /\$[^$\n]+\$/u,
    /\*\*[^*\n]+\*\*/u,
    /==[^=\n]+==/u,
    /~~[^~\n]+~~/u,
    /\*[^*\s][^*\n]*\*/u,
    /_[^_\s][^_\n]*_(?![\p{L}\p{N}])/u,
    /https?:\/\/[^\s)]+/u,
    /\n/u,
    /[^\S\n]+/u,
    /\d+(?:[.,:]\d+)*/u,
    /[\p{L}\p{M}_]+/u,
    /[^\s\p{L}\p{M}\d_]/u,
  ]
    .map((x) => x.source)
    .join("|"),
  "gu",
);
const units = (s: string): string[] => s.match(UNIT) ?? [];
const WORD = /[\p{L}\d]/u;

/** One changed place: what stood there and what stands now. A string is what both texts have. */
type Place = string | [string, string];

/** At most one letter, digit or a few signs: too little to be read as a change of its own. */
const crumb = (place: [string, string]) =>
  place.every((s) => /^[^\p{L}\d\n]*[\p{L}\d]?[^\p{L}\d\n]*$/u.test(s)) && place.some((s) => s.trim());

/** Other words on both sides, and one side begins with the sign that belongs to the word before: «верхний, средний». */
const torn = (place: [string, string]) =>
  place.every((s) => s.trim()) && place.some((s) => /^[,.;:!?…)»”]/u.test(s));

/** The word at the end of a text with the signs after it; nothing when a line begins there. */
function lastWord(text: string): string {
  const row = units(text);
  let n = row.length;
  while (n && !WORD.test(row[n - 1] ?? "") && row[n - 1] !== "\n") n--;
  return n && row[n - 1] !== "\n" ? row.slice(n - 1).join("") : "";
}

/**
 * Two paragraphs, as a person reads their change: a lone space or sign between two changes belongs to both, a change
 * of one letter or one sign takes the word before it, and so does one that begins with the comma of that word. Every
 * letter of both texts stays in the pieces.
 */
export function words(a: string, b: string): Piece[] {
  const places: Place[] = [];
  const found = pieces(units(a), units(b), (token) => (token.trim() ? 10 : 1));
  const takesWord = (place: [string, string]) => crumb(place) || torn(place);
  found.forEach((p, k) => {
    const last = places[places.length - 1];
    if (p.op !== "same") {
      const side = p.op === "del" ? 0 : 1;
      if (Array.isArray(last)) last[side] += p.text;
      else places.push(side ? ["", p.text] : [p.text, ""]);
    } else if (Array.isArray(last) && p.text.trim().length < 2 && !p.text.includes("\n") && found[k + 1]) {
      last[0] += p.text;
      last[1] += p.text;
    } else places.push(p.text);
  });
  return places.flatMap((place, k): Piece[] => {
    if (typeof place === "string") {
      const next = places[k + 1];
      const moved = Array.isArray(next) && takesWord(next) ? lastWord(place) : "";
      const text = place.slice(0, place.length - moved.length);
      return text ? [{ text, op: "same" }] : [];
    }
    const before = places[k - 1];
    const word = typeof before === "string" && takesWord(place) ? lastWord(before) : "";
    const [del, add] = [word + place[0], word + place[1]];
    return [
      ...(del ? [{ text: del, op: "del" as const }] : []),
      ...(add ? [{ text: add, op: "add" as const }] : []),
    ];
  });
}

/** How alike two paragraphs are: 0 — less than a third of common words, they are two different ones. */
function likeness(a: string, b: string): number {
  if (a === b) return 100;
  const x = units(a).filter((u) => WORD.test(u));
  const y = new Set(units(b).filter((u) => WORD.test(u)));
  const part = x.filter((u) => y.has(u)).length / Math.max(x.length, y.size, 1);
  return part >= 1 / 3 ? Math.ceil(part * 90) : 0;
}

/** Two rows of things of one sort, paired in their order: equal ends are set aside, the rest goes by likeness. A thing
 * without a pair stands alone, what was removed before what was added. */
export function paired<T>(a: T[], b: T[], text: (x: T) => string): [T | null, T | null][] {
  const [start, end] = ends(a, b, (x, y) => text(x) === text(y));
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const near = x.map((p) => y.map((r) => likeness(text(p), text(r))));
  const out: [T | null, T | null][] = a.slice(0, start).map((p, i) => [p, b[i] ?? null]);
  const pairs = common(x.length, y.length, (m, n) => near[m]?.[n] ?? 0);
  let i = 0;
  let j = 0;
  for (const [p, r] of [...pairs, [x.length, y.length] as const]) {
    while (i < p) out.push([x[i++] ?? null, null]);
    while (j < r) out.push([null, y[j++] ?? null]);
    if (i < x.length && j < y.length) out.push([x[i++] ?? null, y[j++] ?? null]);
  }
  for (let k = end; k > 0; k--) out.push([a[a.length - k] ?? null, b[b.length - k] ?? null]);
  return out;
}

/** Two whole texts: the paragraphs, then the words inside a pair of them. */
export function compareText(a: string, b: string): Piece[] {
  // a paragraph keeps the empty lines after it, so both texts can be put together again
  const split = (s: string) => s.match(/(?:[^\n]+|\n(?![^\S\n]*\n))+(?:\n[^\S\n]*)*|\n+/g) ?? [];
  const out: Piece[] = [];
  const push = (p: Piece) => {
    const last = out[out.length - 1];
    if (last?.op === p.op) last.text += p.text;
    else out.push({ ...p });
  };
  for (const [x, y] of paired(split(a), split(b), (s) => s.trim())) {
    if (x !== null && y !== null) for (const p of words(x, y)) push(p);
    else if (x !== null) push({ text: x, op: "del" });
    else if (y !== null) push({ text: y, op: "add" });
  }
  return out;
}

/** The pieces as they are drawn: a space is never marked, and one stands between what was removed and what was added. */
export function drawn(row: Piece[]): Piece[] {
  const out: Piece[] = [];
  const space = (text: string) => {
    const last = out[out.length - 1];
    if (!text || (!text.includes("\n") && last?.op === "same" && /\s$/.test(last.text))) return;
    out.push({ text, op: "same" });
  };
  row.forEach((p, k) => {
    if (p.op === "same") {
      out.push(p);
      return;
    }
    const text = p.text.trim();
    const [before = "", after = ""] = [/^\s*/.exec(p.text)?.[0], /\s*$/.exec(p.text)?.[0]];
    if (!text) {
      // only spaces came or went: the new ones stand, nothing is marked
      if (p.op === "add") space(p.text);
      return;
    }
    space(before);
    out.push({ text, op: p.op });
    const next = row[k + 1];
    if (p.op === "del" && next?.op === "add") space(WORD.test(next.text) ? " " : "");
    else out.push({ text: after, op: "same" });
  });
  return out.filter((p) => p.text);
}

// --- a Markdown text with the changes marked in its own words ---

/** The signs around removed and added words in the source of a marked text; the renderer draws them as del and ins. */
export const MARKS = { del: ["\u2e24", "\u2e25"], add: ["\u2e22", "\u2e23"] } as const;
const SIGNS = /[\u2e22-\u2e25]/g;

type Kind = "text" | "head" | "list" | "quote" | "table" | "code" | "rule";
interface Block {
  kind: Kind;
  src: string;
}

const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
const HEAD = /^ {0,3}#{1,6}\s+/;
const RULE = /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const FENCE = /^ {0,3}(`{3,}|~{3,}|\$\$)/;
/** A line that ends the paragraph above it as a list: a number other than 1 is only a number there. */
const FIRST = /^\s*(?:[-*+]|1[.)])\s+\S/;
const UNDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** What stands at the head of a line and is no word: a list sign, a task, «#», «>», the name of a callout. */
const LEAD = /^(?:\s|>|#{1,6}\s|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|\[![^[\]\n]+\][+-]?)*/;

const isMath = (block: Block) => /^\s*\$\$/.test(block.src);
const isTable = (line = "", next = "") => line.includes("|") && next.includes("-") && UNDER.test(next);

/** The blocks of a text from the first line to the last, each with its own lines. */
function blocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  const kindAt = (i: number): Kind => {
    const line = lines[i] ?? "";
    if (FENCE.test(line)) return "code";
    if (HEAD.test(line)) return "head";
    if (RULE.test(line)) return "rule";
    if (/^ {0,3}>/.test(line)) return "quote";
    if (ITEM.test(line)) return "list";
    return isTable(line, lines[i + 1]) ? "table" : "text";
  };
  let i = 0;
  while (i < lines.length) {
    if (!lines[i]?.trim()) {
      i++;
      continue;
    }
    const from = i;
    const kind = kindAt(i);
    const mark = FENCE.exec(lines[i] ?? "")?.[1] ?? "";
    const shut = (line: string) =>
      mark === "$$" ? line.trimEnd().endsWith("$$") : line.trim().startsWith(mark);
    i++;
    if (kind === "code") {
      const oneLine = mark === "$$" && (lines[from] ?? "").trim().length > 4 && shut(lines[from] ?? "");
      if (!oneLine) {
        while (i < lines.length && !shut(lines[i] ?? "")) i++;
        i++;
      }
    } else if (kind === "list") {
      // an item goes on in its own lines, also after an empty one when the next is indented or an item again
      const goesOn = (line: string, next: string) => {
        if (!line.trim()) return ITEM.test(next) || /^\s{2,}\S/.test(next);
        return /^\s{2,}/.test(line) || ["list", "text"].includes(kindAt(i));
      };
      while (i < lines.length && goesOn(lines[i] ?? "", lines[i + 1] ?? "")) i++;
    } else if (kind === "text" && /^ {0,3}(?:=+|-+)\s*$/.test(lines[i] ?? "")) {
      // a line under a title makes it a heading: the same heading by its sign
      out.push({ kind: "head", src: `## ${lines[from]?.trim()}` });
      i++;
      continue;
    } else if (kind !== "head" && kind !== "rule")
      while (i < lines.length && lines[i]?.trim()) {
        const next = kindAt(i);
        if (kind === "text" && next !== "text" && (next !== "list" || FIRST.test(lines[i] ?? ""))) break;
        if (kind === "quote" && next !== "quote" && next !== "text") break;
        i++;
      }
    out.push({ kind, src: lines.slice(from, i).join("\n") });
  }
  return out;
}

const lead = (s: string) => LEAD.exec(s)?.[0] ?? "";

/** The words of every line between the signs; what stands at the head of a line stays outside them. */
function wrap(op: "del" | "add", src: string): string {
  const [open, close] = MARKS[op];
  return src
    .split("\n")
    .map((line) => {
      const head = lead(line);
      const rest = line.slice(head.length).trimEnd();
      return rest && !FENCE.test(line) ? head + open + rest + close : line;
    })
    .join("\n");
}

const cellsOf = (row: string) => {
  const bars = row.replace(/\[\[[^[\]\n]+\]\]/g, (link) => link.replace(/(?<!\\)\|/g, "\\|"));
  return bars
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
};
const rowOf = (cells: string[]) => `| ${cells.join(" | ")} |`;

/** A line of code between the signs: every sign in it is a word. */
const codeLine = (op: "del" | "add", line: string) => {
  const [open, close] = MARKS[op];
  return line.trim() ? open + line + close : line;
};

/** A whole block that came or went. */
function whole(op: "del" | "add", block: Block): string {
  if (block.kind === "rule") return op === "add" ? block.src : "";
  if (block.kind === "code") {
    // a formula on a line of its own stands in a paragraph here: it is drawn whole, with its mark around it
    if (isMath(block)) return codeLine(op, `$${block.src.replace(/\$\$/g, "").trim().replace(/\s+/g, " ")}$`);
    const [first = "", ...rest] = block.src.split("\n");
    return [first, ...rest.map((line, i) => (i < rest.length - 1 ? codeLine(op, line) : line))].join("\n");
  }
  if (block.kind !== "table") return wrap(op, block.src);
  const [head = "", under = "", ...rows] = block.src.split("\n");
  const marked = (row: string) => rowOf(cellsOf(row).map((c) => c && wrap(op, c)));
  return [marked(head), under, ...rows.map(marked)].join("\n");
}

/** The words of two lines or paragraphs with their marks; a mark never goes over the end of a line. */
const inline = (a: string, b: string, own: boolean) =>
  drawn(words(a, b).filter((p) => !own || p.op !== "del"))
    .map(({ text, op }) => {
      if (op === "same") return text;
      const [open, close] = MARKS[op];
      const [first = "", ...rest] = text.split("\n");
      return [open + first + close, ...rest.map((line) => wrap(op, line))].join("\n");
    })
    .join("");

/** The items of a list, each with the lines that belong to it. */
function itemsOf(src: string): string[] {
  const out: string[] = [];
  for (const line of src.split("\n"))
    if (ITEM.test(line) || !out.length) out.push(line);
    else out[out.length - 1] += `\n${line}`;
  return out;
}
const boxOf = (s: string) => /\[([ xX])\]\s+$/.exec(lead(s))?.[1]?.toLowerCase() ?? "";

function changedBlock(a: Block, b: Block, own: boolean): string {
  const both = () => [own ? "" : whole("del", a), whole("add", b)].filter(Boolean).join("\n\n");
  if (a.kind !== b.kind) return both();
  if (a.kind === "code") {
    const [x, y] = [a.src.split("\n"), b.src.split("\n")];
    if (isMath(a) || isMath(b) || x[0] !== y[0]) return both();
    const rows = paired(x.slice(1, -1), y.slice(1, -1), (line) => line.trim());
    const lines = rows.flatMap(([p, r]) => {
      if (p === r) return r === null ? [] : [r];
      const old = p === null || own ? [] : [codeLine("del", p)];
      return [...old, ...(r === null ? [] : [codeLine("add", r)])];
    });
    return [y[0], ...lines, y[y.length - 1]].join("\n");
  }
  if (a.kind === "list")
    return paired(itemsOf(a.src), itemsOf(b.src), (x) => x.trim())
      .flatMap(([x, y]) => {
        if (x === null) return [wrap("add", y ?? "")];
        if (y === null || boxOf(x) !== boxOf(y))
          return [...(own ? [] : [wrap("del", x)]), ...(y === null ? [] : [wrap("add", y)])];
        return [lead(y) + inline(x.slice(lead(x).length), y.slice(lead(y).length), own)];
      })
      .join("\n");
  if (a.kind === "quote") {
    const inner = (s: string) => s.replace(/^ {0,3}> ?/gm, "");
    const [x, y] = [inner(a.src), inner(b.src)];
    if (/^\[![^\]]*\][+-]?/.exec(x)?.[0] !== /^\[![^\]]*\][+-]?/.exec(y)?.[0]) return both();
    return markedText(x, y, own).replace(/^/gm, "> ");
  }
  if (a.kind === "table") {
    const [x, y] = [a.src.split("\n"), b.src.split("\n")];
    if (cellsOf(x[0] ?? "").length !== cellsOf(y[0] ?? "").length) return both();
    const row = (p: string, r: string) => {
      const old = cellsOf(p);
      return rowOf(cellsOf(r).map((c, i) => inline(old[i] ?? "", c, own)));
    };
    const rows = paired(x.slice(2), y.slice(2), (s) => cellsOf(s).join(" | ")).flatMap(([p, r]) => {
      if (p !== null && r !== null) return [row(p, r)];
      if (r === null && own) return [];
      return [rowOf(cellsOf(p ?? r ?? "").map((c) => c && wrap(p === null ? "add" : "del", c)))];
    });
    return [row(x[0] ?? "", y[0] ?? ""), y[1] ?? "", ...rows].join("\n");
  }
  return lead(b.src) + inline(a.src.slice(lead(a.src).length), b.src.slice(lead(b.src).length), own);
}

/**
 * The second text as Markdown with the change from the first one in it: paragraphs in pairs, lists by items, tables by
 * rows and cells. Signs of ours that a text happens to hold are left out of the picture, never out of the record.
 * own: the second text alone, with the words the first one does not have marked in it.
 */
export function markedText(a: string, b: string, own = false): string {
  const [old, now] = [a, b].map((s) => blocks(s.replace(SIGNS, "")));
  return paired(old ?? [], now ?? [], (x) => x.src.trim())
    .map(([x, y]) => {
      if (x && y) return x.src === y.src ? y.src : changedBlock(x, y, own);
      if (x) return own ? "" : whole("del", x);
      return y ? whole("add", y) : "";
    })
    .filter(Boolean)
    .join("\n\n");
}
