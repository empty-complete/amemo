/** The links and the mentions of a record as the lines of its page. Pure: no words of its own and no requests. A record
 * stands once, in the first line that fits: a document → an incoming part_of → the word of its relation → the plural
 * of its kind, for a record that only names this one. */
import type { components } from "../../api/schema";

export type LinkView = components["schemas"]["LinkView"];
type RefLabel = components["schemas"]["RefLabel"];
type KindCount = components["schemas"]["KindCount"];
type Summary = components["schemas"]["RecordSummary"];

export interface Row {
  ref: string;
  label: string;
  kind: string;
  tags: string[];
  value?: components["schemas"]["ValuePieces"];
  /** The date it stands at: of the link, or of the record that names this one. */
  at: string;
  /** Absent: the record names this one («О чём»), nothing ties the two besides. */
  link?: LinkView;
}

export interface Line {
  key: string;
  word: string;
  /** Rows in all, also those that are still to be asked. */
  count: number;
  /** Tags that tell what is inside, three at most. */
  tags: string[];
  /** What the links give. */
  rows: Row[];
  /** Kinds of the mentions that stand here too: they are asked when the line opens. */
  asks: string[];
  /** The parts of this record: sorted by name, with «Разделить на части…». */
  parts: boolean;
  /** The kinds a new row of this line has. */
  kinds: string[];
}

export interface Words {
  documents: string;
  /** A relation whose other end has no word. */
  other: string;
  /** The word of a relation from this side; none: the vocabulary has none. */
  rel: (rel: string, incoming: boolean, many: boolean) => string | undefined;
  /** A kind in the plural. */
  kind: (code: string) => string;
}

export interface Found {
  self: string;
  /** The thing in the grey line, and the records shown as values of this one: they are not said twice. */
  place?: string;
  values: readonly string[];
  links: readonly LinkView[];
  /** What this record is about. */
  about: readonly RefLabel[];
  /** The records about it, by kind; one that a link ties to it is not counted there. */
  kinds: readonly KindCount[];
  tags: readonly string[];
}

export interface Shape {
  /** Records in all, each once. */
  total: number;
  /** Five or fewer: rows, no lines. */
  few: boolean;
  lines: Line[];
  /** Seven groups and more: all but the first five, in one line of words. */
  rest: Line[];
}

const FEW = 5;
const LINES = 6;
const FIRST = 5;
const TAGS = 3;

const DOCUMENTS = new Set(["document", "edition"]);
/** Relations that say the same from both ends, and those that are one line under one word. */
const RELATED = new Set(["see_also", "related", "same_as"]);
/** Joining two records is no link of either (Details.tsx). */
const HIDDEN = new Set(["merged_into"]);
const AWAY = new Set(["deprecated", "rejected"]);

/** A link worth a row: not to a record that is joined or put away. */
export const usable = ({ rel, other }: LinkView) =>
  !HIDDEN.has(rel) && !other.merged && !AWAY.has(other.status ?? "");
/** The other record took the place of this one. */
export const replaces = ({ rel, direction }: LinkView) => rel === "supersedes" && direction === "in";

const bare = (ref: string) => ref.replace(/^(atm|ent):/, "");

/** The tags on two rows at least, the most frequent first, without those of the record itself. */
function shared(rows: readonly Row[], own: readonly string[]): string[] {
  const count = new Map<string, number>();
  for (const row of rows) for (const tag of new Set(row.tags)) count.set(tag, (count.get(tag) ?? 0) + 1);
  return [...count]
    .filter(([tag, n]) => n > 1 && !own.includes(tag))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag);
}

/** The first page of the mentions as rows; the ones that stand elsewhere already are left out. */
export function mentionRows(items: readonly Summary[], stands: ReadonlySet<string>): Row[] {
  return items
    .filter((r) => !stands.has(bare(r.ref)))
    .map((r) => ({
      ref: r.ref,
      label: r.label,
      kind: r.kind_or_class,
      tags: r.tags ?? [],
      value: r.value,
      at: r.recorded_at,
    }));
}

/** The records that have their place without a request: this one, the thing in the grey line, values, links. */
export function standing(found: Found): Set<string> {
  return new Set(
    [
      found.self,
      ...(found.place ? [found.place] : []),
      ...found.values,
      ...found.about.map((a) => a.ref),
      ...found.links.map((l) => l.other.ref),
    ].map(bare),
  );
}

export function groups(found: Found, words: Words): Shape {
  const lines = new Map<string, Line>();
  const line = (key: string, word: string, parts = false): Line => {
    const there = lines.get(key);
    if (there) return there;
    const made: Line = { key, word, count: 0, tags: [], rows: [], asks: [], parts, kinds: [] };
    lines.set(key, made);
    return made;
  };
  const documents = () => line("documents", words.documents);
  const mention = (kind: string) => line(`kind:${kind}`, words.kind(kind));
  /** Which line a link stands in: the word decides, so two relations with one word are one line. */
  const ofRel = (rel: string, incoming: boolean): Line => {
    const word = words.rel(rel, incoming, false);
    if (!word) return line("other", words.other);
    if (rel === "part_of" && incoming) return line("parts", word, true);
    return line(RELATED.has(rel) ? "related" : `rel:${word}`, word);
  };
  const seen = new Set([found.self, ...(found.place ? [found.place] : []), ...found.values].map(bare));
  const add = (to: Line, row: Row) => {
    seen.add(bare(row.ref));
    to.rows.push(row);
    if (row.kind && !to.kinds.includes(row.kind)) to.kinds.push(row.kind);
  };
  const ties = found.links.filter(usable).map((l) => ({ link: l, incoming: l.direction === "in" }));
  // the order of the lines decides where a record with two links stands
  const rank = ({ link, incoming }: (typeof ties)[number]) =>
    incoming && ["part_of", "about"].includes(link.rel) && DOCUMENTS.has(link.other.kind ?? "")
      ? 0
      : incoming && link.rel === "part_of"
        ? 1
        : incoming && link.rel === "about"
          ? 3
          : 2;
  for (const step of [0, 1, 2, 3])
    for (const one of ties) {
      if (rank(one) !== step || seen.has(bare(one.link.other.ref))) continue;
      const { link, incoming } = one;
      const kind = link.other.kind ?? link.other.entity_class ?? "";
      add(step === 0 ? documents() : step === 3 ? mention(kind) : ofRel(link.rel, incoming), {
        ref: link.other.ref,
        label: link.other.label,
        kind,
        tags: link.other.tags ?? [],
        value: link.other.value,
        at: link.created_at ?? "",
        link,
      });
    }
  for (const a of found.about) {
    if (seen.has(bare(a.ref))) continue;
    add(ofRel("about", false), { ref: a.ref, label: a.label, kind: a.kind ?? "", tags: [], at: "" });
  }
  const linked = new Set(found.links.map((l) => bare(l.other.ref)));
  const shown = new Set(found.values.map(bare).filter((ref) => !linked.has(ref))).size;
  for (const { kind, count, tags } of found.kinds) {
    // a parameter shown as a value above does not come again
    const left = kind === "parameter" ? count - shown : count;
    if (left <= 0) continue;
    const to = DOCUMENTS.has(kind) ? documents() : mention(kind);
    to.asks.push(kind);
    to.count += left;
    if (!to.kinds.includes(kind)) to.kinds.push(kind);
    to.tags.push(...tags);
  }
  const all = [...lines.values()];
  for (const one of all) {
    one.count += one.rows.length;
    one.tags = [...new Set([...shared(one.rows, found.tags), ...one.tags])].slice(0, TAGS);
    const rel = one.rows[0]?.link;
    if (rel && one.count > 1 && one.key.startsWith("rel:"))
      one.word = words.rel(rel.rel, rel.direction === "in", true) ?? one.word;
  }
  all.sort((a, b) => b.count - a.count);
  const total = all.reduce((n, one) => n + one.count, 0);
  const cut = all.length > LINES ? FIRST : all.length;
  return { total, few: total <= FEW, lines: all.slice(0, cut), rest: all.slice(cut) };
}

/** The lines without the record that the grey line has named: what replaced this one. */
export function unsaid(lines: readonly Line[], told: string | undefined): readonly Line[] {
  if (!told) return lines;
  return lines.flatMap((line) => {
    const rows = line.rows.filter((r) => r.ref !== told || !r.link || !replaces(r.link));
    const count = line.count - line.rows.length + rows.length;
    return count ? [{ ...line, rows, count }] : [];
  });
}

/** Parts by name, numbers as numbers; everything else the newest first, of one day by name. */
export function sorted(rows: readonly Row[], parts: boolean, lang: string): Row[] {
  const by = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
  return [...rows].sort(
    (a, b) =>
      (parts ? 0 : b.at.slice(0, 10).localeCompare(a.at.slice(0, 10))) || by.compare(a.label, b.label),
  );
}
