import type { components } from "../../api/schema";
import { selectedWords, WIKI, wikiParts, writtenWords } from "../../ui/textMarks";

export type Source = components["schemas"]["DialogueSource"];
export type Entry =
  | { kind: "source"; source: Source; title?: string; wholeAtom?: boolean; passive?: boolean }
  | { kind: "graph"; edges: readonly { src: string; dst: string; rel: string }[] }
  /** Words of the open record without a place in its saved text: typed just now, or found there twice. */
  | { kind: "draft"; atom: string; quote: string; passive?: boolean }
  | { kind: "document"; object: string; version: number; name?: string };

export function selectionRange(text: string, from: number, to: number) {
  if (from < 0 || from >= to || to > text.length) return null;
  const start = Array.from(text.slice(0, from)).length;
  const quote = text.slice(from, to);
  return { start, end: start + Array.from(quote).length, quote };
}

/** Stands for a letter the page does not show; it may come between two letters of one word. */
const HIDDEN = "\ue000";
const hide = (words: string) => HIDDEN.repeat(words.length);
/** The stored text without what the page does not show: addresses of links, the marks of headings, lists, tasks and
 * callouts, the line under the head of a table. Every letter keeps its place. */
const withoutHidden = (text: string) =>
  text
    .replace(WIKI, (all, inside: string) => {
      const { from, till } = wikiParts(inside);
      return hide(all.slice(0, from + 2)) + inside.slice(from, till) + hide(all.slice(till + 2));
    })
    .replace(/(?<=\])\([^()\n]*\)|!(?=\[)/g, hide)
    .replace(/^[ \t>|:-]+$/gm, hide)
    .replace(/^(?:[ \t>]|(?:#{1,6}|[-+*]|\d+[.)])[ \t]|\[[ xX]\][ \t]|\[![^[\]\n]+\][+-]?)+/gm, hide);

/** Where drawn words stand in the stored text. Signs of Markdown are passed over everywhere; spaces, lines and the
 * bars of a table only between two words: the cells «1» and «5» are not «15». */
function storedPlaces(text: string, words: string) {
  const shown = withoutHidden(text);
  const drawn = words.replace(/\s+/g, " ");
  const first = drawn.charAt(0);
  const found: [number, number][] = [];
  for (let from = shown.indexOf(first); first && from >= 0; from = shown.indexOf(first, from + 1)) {
    let at = from;
    let n = 0;
    let apart = false;
    for (; n < drawn.length && at < shown.length; at++) {
      const sign = shown.charAt(at);
      const between = drawn[n] === " ";
      if (between ? apart && sign === drawn[n + 1] : sign === drawn[n]) {
        n += between ? 2 : 1;
        apart = false;
      } else if (between && /[\s|]/.test(sign)) apart = true;
      else if (sign !== HIDDEN && !"*_~=`[]\\".includes(sign)) break;
    }
    if (n === drawn.length) found.push([from, at]);
  }
  return found;
}

export function renderedRange(root: HTMLElement, text: string, selection: Selection | null) {
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const quote = selectedWords(range);
  if (!quote) return null;
  let from: number;
  if (root.textContent === text || root.textContent === text + "\n") {
    const prefix = range.cloneRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(range.startContainer, range.startOffset);
    from = prefix.toString().length;
  } else {
    const words = quote.trim();
    // twice on the page, be it in code or in an address: which of them is meant is not known
    const page = writtenWords(root.cloneNode(true) as HTMLElement);
    if (page.indexOf(words) !== page.lastIndexOf(words)) return null;
    const places = storedPlaces(text, words);
    // once on the page and twice in the text: «1*5» is not «15», its sign is drawn
    const exact = places.filter(([start, end]) => text.slice(start, end) === words);
    const [place, another] = exact.length ? exact : places;
    if (another) return null;
    if (place) return selectionRange(text, ...place);
    from = text.indexOf(quote);
    if (from < 0 || text.indexOf(quote, from + 1) !== -1) return null;
  }
  return text.slice(from, from + quote.length) === quote
    ? selectionRange(text, from, from + quote.length)
    : null;
}

/** A record named in the words of a question by hand: «[[Name]]», «@Name». */
export type Mention = { ref: string; label: string };
type Draft = { text: string; named: readonly Mention[] };
const drafts = new Map<string, Draft>();
const candidates = new Map<string, readonly Entry[]>();
const subs = new Set<() => void>();
const empty: readonly Entry[] = [];
const emit = () => {
  for (const fn of subs) fn();
};
export const subscribe = (fn: () => void) => {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
};
export { ownerKey } from "./results";
export const draftKey = (owner: string, thread: string | null) => JSON.stringify([owner, thread]);
/** What the page beside the panel shows now. */
export const visible = (owner: string) => candidates.get(owner) ?? empty;
const blank: Draft = { text: "", named: [] };
export const draft = (key: string) => drafts.get(key) ?? blank;
/** Questions the service does not have, each with the key of its field. The talk answers (sent.ts), loaded later. */
let unsent = (): readonly (readonly [string, Draft])[] => [];
export function tellUnsent(answer: typeof unsent) {
  unsent = answer;
}
/** The page may load anew («Обновить»): what stands in the fields waits in the storage of this tab, once, and the
 * questions that never reached the service with it. One that is being answered does not: it stands in its talk. */
const KEPT = "amemo.chat.drafts";
export function keepDrafts() {
  const typed = new Map([...drafts].filter(([, d]) => d.text.trim()));
  for (const [key, q] of [...unsent()].reverse()) {
    const had = typed.get(key);
    typed.set(key, had ? { text: `${q.text}\n${had.text}`, named: [...q.named, ...had.named] } : q);
  }
  try {
    if (typed.size) sessionStorage.setItem(KEPT, JSON.stringify([...typed]));
    else sessionStorage.removeItem(KEPT);
  } catch {
    // no storage, or no room in it: the text lives until the page goes
  }
}
export function takeDrafts() {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "[]") as [string, Partial<Draft>][];
    sessionStorage.removeItem(KEPT);
    // kept by the page before the update, it may name no records
    for (const [key, d] of kept) if (!drafts.has(key)) drafts.set(key, { ...blank, ...d });
  } catch {
    // nothing was kept
  }
}
if (typeof window !== "undefined") {
  takeDrafts();
  window.addEventListener("pagehide", keepDrafts);
}
export function updateDraft(key: string, patch: Partial<Draft>) {
  drafts.set(key, { ...draft(key), ...patch });
  emit();
}
/** The first response assigns the thread ID while the owner can still be typing. */
export function bindNewThread(owner: string, thread: string) {
  const key = draftKey(owner, null);
  drafts.set(draftKey(owner, thread), draft(key));
  drafts.delete(key);
  emit();
}
export function showContext(owner: string, entries: readonly Entry[]) {
  candidates.set(owner, entries);
  emit();
  return () => {
    if (candidates.get(owner) === entries) {
      candidates.delete(owner);
      emit();
    }
  };
}

const atomOf = (entry: Entry) =>
  entry.kind === "source" ? `atm:${entry.source.atom}` : entry.kind === "draft" ? `atm:${entry.atom}` : null;
/** The records a question is about: those named in its words, else what lies open beside the panel. */
export function recordsOf(owner: string, { text, named }: Draft, most: number): string[] {
  const said = named.filter(({ label }) => text.includes(label)).map(({ ref }) => ref);
  const open = visible(owner).flatMap((entry) => atomOf(entry) ?? []);
  return [...new Set([...said, ...open])].slice(0, most);
}
/** Selected words that have gone with a question: they go with no other one until something is selected anew. */
const spent = new WeakSet<Entry>();
/** The words selected in the open record. More than the service takes are the record itself. */
export function selectedOf(owner: string, most: number): string | undefined {
  const [quote = ""] = visible(owner).flatMap((entry) => {
    if ((entry.kind !== "source" && entry.kind !== "draft") || entry.passive || spent.has(entry)) return [];
    return [entry.kind === "source" ? entry.source.quote : entry.quote];
  });
  return quote.length > most ? undefined : quote || undefined;
}
export function spendSelected(owner: string) {
  for (const entry of visible(owner)) spent.add(entry);
}
/** The text has moved under a selection, and `to` is made of it now: what went with a question stays gone. */
export function moveSelected(from: Entry, to: Entry) {
  if (spent.has(from)) spent.add(to);
}
/** The question that took them is back in the field, and they wait for it again. */
export function returnSelected(owner: string) {
  for (const entry of visible(owner)) spent.delete(entry);
}

// What another page gives to the panel: it waits for the panel, and nothing is sent.
export type Launch = {
  words: string;
  named: readonly Mention[];
  files: readonly { object: string; version: number; name?: string }[];
};
const launches = new Map<string, Launch>();
const launch = (owner: string, item: Launch) => {
  launches.set(owner, item);
  emit();
  window.dispatchEvent(new Event("amemo:dialogue-context"));
};
export const pendingLaunch = (owner: string) => launches.get(owner);
/** Records chosen on the map come as links in the words, a file as a file of the question. */
export function launchContext(owner: string, entries: readonly Entry[]) {
  const named = new Map<string, Mention>();
  for (const entry of entries) {
    const ref = atomOf(entry);
    // the page that lies open goes with the question anyway
    if (ref && entry.kind === "source" && !entry.passive && entry.title)
      named.set(ref, { ref, label: entry.title });
  }
  launch(owner, {
    words: [...named.values()].map(({ label }) => `[[${label}]]`).join(" "),
    named: [...named.values()],
    files: entries.flatMap((e) =>
      e.kind === "document" ? [{ object: e.object, version: e.version, name: e.name }] : [],
    ),
  });
}
/** Words of the search window for the field of the panel. */
export const launchWords = (owner: string, text: string) =>
  launch(owner, { words: text, named: [], files: [] });
/** Takes the words into the field: what was typed there before stays, they stand on a line of their own after it. */
export function takeLaunch(owner: string, key: string): Launch["files"] {
  const item = launches.get(owner);
  launches.delete(owner);
  const had = draft(key);
  const text = had.text.trimEnd();
  if (item?.words && text !== item.words)
    updateDraft(key, {
      text: text ? `${text}\n${item.words}` : item.words,
      named: [...had.named, ...item.named],
    });
  else emit();
  return item?.files ?? [];
}

/** The records of a context preview of the service, each source with its record's title. */
export function previewEntries(preview: {
  sources: readonly Source[];
  nodes: readonly { atom: string; title?: string }[];
}): Entry[] {
  const titles = new Map(preview.nodes.map((n) => [n.atom, n.title]));
  return preview.sources.map((source) => ({
    kind: "source" as const,
    wholeAtom: true,
    source,
    title: titles.get(source.atom),
  }));
}
