import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import { selectedWords, WIKI, wikiParts, writtenWords } from "../../ui/textMarks";

export type Source = components["schemas"]["DialogueSource"];
export type Entry =
  // title and name are for the chips only; they are not sent
  | { kind: "source"; source: Source; title?: string; wholeAtom?: boolean; passive?: boolean }
  | { kind: "graph"; edges: readonly { src: string; dst: string; rel: string }[] }
  | { kind: "draft"; quote: string }
  | { kind: "document"; object: string; version: number; name?: string }
  | { kind: "mention"; type: string; id: string; label: string };

export function freezeContext<T extends object>(items: readonly T[]): T[] {
  return items.map((item) => Object.freeze(structuredClone(item)));
}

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

type Draft = {
  explicitEmpty?: boolean;
  text: string;
  entries: readonly Entry[] | null;
  scroll: number;
  scoped: boolean;
};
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
export const visible = (owner: string) => candidates.get(owner) ?? empty;
const blank: Draft = { text: "", entries: null, scroll: 0, scoped: false };
export const draft = (key: string) => drafts.get(key) ?? blank;
/** Is this text of this field with the service already? The panel answers (files.ts): it is loaded later. */
let onItsWay = (_key: string, _text: string) => false;
export function tellOnItsWay(answer: typeof onItsWay) {
  onItsWay = answer;
}
/** The page may load anew («Обновить»): what stands in the fields waits in the storage of this tab, once. A question
 * that is being answered does not: it stands in its chat. */
const KEPT = "amemo.chat.drafts";
export function keepDrafts() {
  const typed = [...drafts].filter(([key, d]) => d.text.trim() && !onItsWay(key, d.text));
  try {
    if (typed.length) sessionStorage.setItem(KEPT, JSON.stringify(typed));
    else sessionStorage.removeItem(KEPT);
  } catch {
    // no storage, or no room in it: the text lives until the page goes
  }
}
export function takeDrafts() {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "[]") as [string, Draft][];
    sessionStorage.removeItem(KEPT);
    for (const [key, d] of kept) if (!drafts.has(key)) drafts.set(key, d);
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
const launches = new Map<string, readonly Entry[]>();
export const pendingLaunch = (owner: string) => launches.get(owner);
export function launchContext(owner: string, entries: Entry[]) {
  launches.set(owner, freezeContext(entries));
  emit();
  window.dispatchEvent(new Event("amemo:dialogue-context"));
}
export function attachLaunch(owner: string, key: string) {
  const entries = launches.get(owner);
  if (!entries) return;
  launches.delete(owner);
  updateDraft(key, { scoped: true, entries });
}
/** Words of the search window for the field of the panel: they wait for the panel, and nothing is sent. */
const words = new Map<string, string>();
export const pendingWords = (owner: string) => words.get(owner);
export function launchWords(owner: string, text: string) {
  words.set(owner, text);
  emit();
  window.dispatchEvent(new Event("amemo:dialogue-context"));
}
export function takeWords(owner: string, key: string) {
  const text = words.get(owner);
  words.delete(owner);
  // what was typed there before stays, the words stand on a line of their own after it
  const had = draft(key).text.trimEnd();
  if (text && had !== text) writeDraft(owner, key, had ? `${had}\n${text}` : text);
  else emit();
}
export function writeDraft(owner: string, key: string, text: string) {
  const entries = draft(key).entries ?? (text ? freezeContext(visible(owner)) : null);
  updateDraft(key, {
    text,
    entries,
    scoped: draft(key).scoped || !!entries?.length,
  });
}
/** Chips of a context preview of the service: each source with its record's title. */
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

/** The records that go along whole, read again right before they are sent, with the links between them: an edit made
 *  meanwhile goes too. A part chosen by hand stays as it was chosen. When the records cannot be read everything stays,
 *  and the service says why it does not take them. */
export async function renewed(entries: readonly Entry[], language: "en" | "ru"): Promise<readonly Entry[]> {
  const whole = (e: Entry) => e.kind === "source" && e.wholeAtom;
  if (!entries.some(whole)) return entries;
  const atoms = [...new Set(entries.flatMap((e) => (e.kind === "source" ? [e.source.atom] : [])))];
  const now = await api
    .POST("/catalyst/dialogue/context", { body: { atoms, language } })
    .then(data)
    .catch(() => null);
  if (!now) return entries;
  const seen = new Set<string>();
  return entries.flatMap((e): readonly Entry[] => {
    if (e.kind === "graph") return [{ ...e, edges: now.edges }];
    if (e.kind !== "source" || !e.wholeAtom) return [e];
    const { atom } = e.source;
    if (seen.has(atom)) return [];
    seen.add(atom);
    return now.sources.filter((source) => source.atom === atom).map((source) => ({ ...e, source }));
  });
}

/** What a research can read: records, files and their links; unsaved text only beside a record. Whole crystals and
 *  mentioned roles are not read by it, so they are neither shown nor sent. */
export function researched(entries: readonly Entry[]): readonly Entry[] {
  const records = entries.some((e) => e.kind === "source");
  return entries.filter(
    (e) =>
      e.kind === "source" || e.kind === "document" || (records && (e.kind === "graph" || e.kind === "draft")),
  );
}

export function contextPayload(
  text: string,
  entries: readonly Entry[],
): components["schemas"]["DialogueContext"] {
  const sources = entries.flatMap((e) => (e.kind === "source" ? [e.source] : []));
  return {
    message: text,
    ...(entries.some((e) => e.kind === "graph")
      ? {
          edges: entries
            .flatMap((e) => (e.kind === "graph" ? e.edges : []))
            .filter((edge) =>
              [edge.src, edge.dst].every((ref) => sources.some((s) => "atm:" + s.atom === ref)),
            ),
        }
      : {}),
    scope: {
      atoms: [...new Set(sources.map((s) => s.atom))],
      crystals: [
        ...new Set([
          ...sources.map((s) => s.crystal),
          ...entries.flatMap((e) => (e.kind === "mention" && e.type === "crystal" ? [e.id] : [])),
        ]),
      ],
    },
    sources,
    drafts: entries.flatMap((e) => (e.kind === "draft" ? [e.quote] : [])),
    documents: entries.flatMap((e) =>
      e.kind === "document" ? [{ object: e.object, version: e.version }] : [],
    ),
    mentions: entries.flatMap((e) => (e.kind === "mention" ? [{ kind: e.type, id: e.id }] : [])),
  };
}
