// Документ записи: шапка YAML (поля и свои ключи) + тело Markdown — правила разд. 5.4 спецификации.
import { parse, stringify } from "yaml";
import type { components } from "../../api/schema";
import { formatValue } from "../../ui/format";
import { type LangString, pickText } from "../../ui/lang";
import { leadOf, summaryOf, textOf } from "../../ui/textOf";
import type { Value } from "./Facts";

type Qualifier = { property: string; label?: LangString; value_text?: string | null };
export interface AtomPayload {
  kind?: string;
  label: LangString;
  summary_plain?: LangString | null;
  description?: LangString | null;
  body?: LangString | null;
  tags?: string[];
  basis?: string | null;
  qualifiers?: Qualifier[];
}
export interface RefLabel {
  ref: string;
  label: string;
}
export interface SourceLike {
  object_name?: string;
  quote?: string | null;
  selectors?: { type: string; value?: unknown; label?: string }[];
}
export interface DocRecord {
  kind: string;
  label: string;
  summary_plain: string;
  body: string;
  about: string[];
  tags: string[];
  basis?: string;
  quote?: string;
  source?: string;
  page?: string;
  qualifiers: Record<string, string>;
  links: { rel: "see_also"; label: string }[];
}

/** The keys of the document itself: an own property of the same name is not read back. */
export const KNOWN = new Set(["kind", "about", "source", "page", "tags", "basis"]);
const WIKI = /\[\[([^\]\n]+)\]\]/g;

const wikiLabels = (s: string) => [...s.matchAll(WIKI)].map((m) => m[1] as string);

/** words: the plain sentence and the text; without it they are the ones a reader sees (the draft of an editor gives
 * its own, whole). about null: no such row, for a source that is read back, where a name alone leads to no record. */
export function recordToDocument(
  p: AtomPayload,
  about: RefLabel[] | null = [],
  sources: SourceLike[] = [],
  lang = "ru",
  words = { summary: summaryOf(p, lang), body: textOf(p, lang) },
): string {
  const head: Record<string, unknown> = { kind: p.kind ?? "note" };
  // «о чём» и теги в шапке всегда, пустые тоже: видно, что их можно заполнить
  if (about) head.about = about.length ? about.map((a) => `[[${a.label}]]`).join(", ") : null;
  const s = sources[0];
  if (s?.object_name) {
    head.source = s.object_name;
    const page = s.selectors?.find((x) => x.type === "page");
    if (page) head.page = page.label ?? String(page.value);
  }
  if (p.tags?.length) head.tags = p.tags;
  else head.tags = [];
  if (p.basis) head.basis = p.basis;
  for (const q of p.qualifiers ?? []) if (q.value_text) head[q.property] = q.value_text;
  // [[…]] в YAML — строка в кавычках; в документе их не видно, как в Obsidian.
  const yaml = stringify(head, { lineWidth: 0 })
    .replace(/"(\[\[[^"]+\]\](?:, \[\[[^"]+\]\])*)"/g, "$1")
    .replace(/^about: null$/m, "about:");
  const { summary, body } = words;
  const quote = s?.quote ? `\n## Цитата\n> ${s.quote}\n` : "";
  return `---\n${yaml}---\n# ${pickText(p.label, lang)}\n${summary ? `\n${summary}\n` : ""}${quote}${body ? `\n${body}\n` : ""}`;
}

/** summary — the document was written with a plain sentence of its own; without one its first paragraph is the start
 * of the text and stays there. sourced — it has a source: without one «Цитата» is a heading of the text as any other,
 * for no quote could hold its words. */
export function documentToRecord(doc: string, summary = true, sourced = true): DocRecord {
  const m = doc.match(/^---\n([\s\S]*?)\n?---\n([\s\S]*)$/);
  const rawHead = (m?.[1] ?? "").replace(
    /^(\w+): (\[\[.*\]\])\s*$/gm,
    (_, k, v) => `${k}: ${JSON.stringify(v)}`,
  );
  const head = ((m ? parse(rawHead) : null) ?? {}) as Record<string, unknown>;
  const lines = (m ? (m[2] ?? "") : doc).replace(/^\n+/, "").split("\n");
  const label = (lines[0] ?? "").replace(/^#\s+/, "").trim();
  let rest = lines.slice(1).join("\n").trim();
  let quote: string | undefined;
  const qm = sourced && rest.match(/(?:^|\n)##\s*Цитата\s*\n((?:>.*(?:\n|$))+)/);
  if (qm) {
    quote = (qm[1] ?? "").replace(/^>\s?/gm, "").replace(/\n/g, " ").trim();
    rest = rest.replace(qm[0], "\n").trim();
  }
  const first = rest.split(/\n\s*\n/)[0] ?? "";
  const isPara = summary && first && !/^(#|>|-|\*|\d+\.|\$\$|```)/.test(first.trimStart());
  const summary_plain = isPara ? first.trim() : "";
  const body = (isPara ? rest.slice(first.length) : rest).trim();
  const qualifiers: Record<string, string> = {};
  for (const [k, v] of Object.entries(head)) if (!KNOWN.has(k) && v != null) qualifiers[k] = String(v);
  return {
    kind: String(head.kind ?? "note"),
    label,
    summary_plain,
    body,
    about: wikiLabels(String(head.about ?? "")),
    tags: Array.isArray(head.tags) ? head.tags.map(String) : [],
    basis: head.basis ? String(head.basis) : undefined,
    quote,
    source: head.source ? String(head.source) : undefined,
    page: head.page != null ? String(head.page) : undefined,
    qualifiers,
    links: wikiLabels(body).map((l) => ({ rel: "see_also" as const, label: l })),
  };
}

type Whole = Omit<AtomPayload, "qualifiers"> & {
  aliases?: string[] | null;
  codes?: string[] | null;
  valid_from?: string | null;
  valid_to?: string | null;
  qualifiers?: Value[] | null;
  bib?: Record<string, unknown> | null;
  content?: { values?: Value[] | null; formula?: { latex?: string } | null } | null;
};

const filled = ([key, v]: [string, unknown]) =>
  key !== "id" && v != null && v !== "" && !(typeof v === "object" && !Object.keys(v as object).length);
/** One thing is written as itself, several as a list. */
const few = (all: readonly string[]) => (all.length > 1 ? all : all[0]);

/** «Исходник» of a page: the whole record as Markdown with its properties in the head, only the filled ones. Read
 * only: the document of the editor (recordToDocument) has fewer of them. sources: as the page names them. */
export function wholeDocument(
  view: components["schemas"]["RecordView"],
  sources: readonly string[],
  lang: string,
): string {
  const p = view.payload as unknown as Whole;
  const values = [...(p.content?.values ?? []), ...(p.qualifiers ?? [])];
  const head = {
    kind: p.kind,
    about: view.about?.map((a) => `[[${a.label}]]`).join(", "),
    ...Object.fromEntries(values.map((v) => [pickText(v.label, lang) || v.property, formatValue(v, lang)])),
    aliases: p.aliases,
    codes: p.codes,
    valid_from: p.valid_from,
    valid_to: p.valid_to,
    ...p.bib,
    source: few(sources),
    attachments: few((view.attachments ?? []).map((f) => f.label)),
    tags: p.tags,
    basis: p.basis,
  };
  const yaml = stringify(Object.fromEntries(Object.entries(head).filter(filled)), { lineWidth: 0 }).replace(
    /"(\[\[[^"]+\]\](?:, \[\[[^"]+\]\])*)"/g,
    "$1",
  );
  const latex = p.content?.formula?.latex;
  const parts = [
    `# ${pickText(p.label, lang)}`,
    leadOf(p, lang),
    textOf(p, lang),
    latex && `$$\n${latex}\n$$`,
    ...view.sources.map((s) => s.quote && `> ${s.quote.replaceAll("\n", "\n> ")}`),
  ];
  return `---\n${yaml}---\n${parts.filter(Boolean).join("\n\n")}\n`;
}
