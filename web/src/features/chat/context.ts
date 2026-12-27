import { auth } from "../../api/auth";
import type { components } from "../../api/schema";
import { WIKI, wikiParts } from "../../ui/textMarks";

export type Source = components["schemas"]["DialogueSource"];
export type Entry =
  // title, name and titles are for the chips only (titles instead of ids); they are not sent
  | {
      kind: "source";
      source: Source;
      title?: string;
      wholeAtom?: boolean;
      passive?: boolean;
      pinned?: boolean;
    }
  | {
      kind: "graph";
      edges: readonly { src: string; dst: string; rel: string }[];
      titles?: Readonly<Record<string, string>>;
      pinned?: boolean;
    }
  | { kind: "draft"; quote: string; pinned?: boolean }
  | {
      kind: "document";
      object: string;
      version: number;
      name?: string;
      pinned?: boolean;
    }
  | {
      kind: "mention";
      type: string;
      id: string;
      label: string;
      pinned?: boolean;
    };

export function freezeContext<T extends object>(items: readonly T[]): T[] {
  return items.map((item) => Object.freeze(structuredClone(item)));
}

export function selectionRange(text: string, from: number, to: number) {
  if (from < 0 || from >= to || to > text.length) return null;
  const start = Array.from(text.slice(0, from)).length;
  const quote = text.slice(from, to);
  return { start, end: start + Array.from(quote).length, quote };
}

const blank = (hidden: string) => " ".repeat(hidden.length);
/** The stored text with spaces for what the page does not show: addresses of links, the marks of lists, tasks and
 * callouts, the line under the head of a table. Every letter keeps its place. */
const withoutHidden = (text: string) =>
  text
    .replace(WIKI, (_all, inside: string) => {
      const { from, till } = wikiParts(inside);
      return `  ${blank(inside.slice(0, from))}${inside.slice(from, till)}${blank(inside.slice(till))}  `;
    })
    .replace(/(?<=\])\([^()\n]*\)|!(?=\[)/g, blank)
    .replace(/^[ \t>|:-]+$/gm, blank)
    .replace(/^(?:[ \t>]|(?:[-+*]|\d+[.)])[ \t]|\[[ xX]\][ \t]|\[![^[\]\n]+\][+-]?)+/gm, blank);

/** Where drawn words stand in the stored text: signs of Markdown and spaces between the letters are passed over. */
function storedPlaces(text: string, quote: string) {
  const shown = withoutHidden(text);
  const words = quote.replace(/\s+/g, "");
  const first = words.charAt(0);
  const found: [number, number][] = [];
  for (let from = shown.indexOf(first); first && from >= 0; from = shown.indexOf(first, from + 1)) {
    let at = from;
    let n = 0;
    for (; n < words.length && at < shown.length; at++)
      if (shown[at] === words[n]) n++;
      else if (!/[\s*_~=`#>|[\]\\]/.test(shown.charAt(at))) break;
    if (n === words.length) found.push([from, at]);
  }
  return found;
}

export function renderedRange(root: HTMLElement, text: string, selection: Selection | null) {
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  // the word of a callout without a title is drawn, not written: it has no place in the text
  const drawn = range.cloneContents();
  for (const word of drawn.querySelectorAll("[data-drawn]")) word.remove();
  const quote = drawn.textContent ?? "";
  if (!quote) return null;
  let from: number;
  if (root.textContent === text || root.textContent === text + "\n") {
    const prefix = range.cloneRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(range.startContainer, range.startOffset);
    from = prefix.toString().length;
  } else {
    const [place, another] = storedPlaces(text, quote);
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
export const ownerKey = (base?: string, agent?: string) => JSON.stringify([base, agent, auth.generation()]);
export const draftKey = (owner: string, thread: string | null) => JSON.stringify([owner, thread]);
export const visible = (owner: string) => candidates.get(owner) ?? empty;
const blank: Draft = { text: "", entries: null, scroll: 0, scoped: false };
export const draft = (key: string) => drafts.get(key) ?? blank;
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
export function mergePinned(previous: readonly Entry[], current: readonly Entry[]) {
  const identity = ({ pinned: _pinned, ...entry }: Entry) => JSON.stringify(entry);
  const pinned = previous.filter((item) => item.pinned);
  const keys = new Set(pinned.map(identity));
  return [...pinned, ...freezeContext(current.filter((item) => !keys.has(identity(item))))];
}
export function attachLaunch(owner: string, key: string) {
  const entries = launches.get(owner);
  if (!entries) return;
  launches.delete(owner);
  updateDraft(key, { scoped: true, entries: mergePinned(draft(key).entries ?? [], entries) });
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

/** Record titles by reference (atm:…) for the chip of selected links. */
export function titlesOf(nodes: readonly { atom: string; title?: string }[]) {
  return Object.fromEntries(nodes.flatMap((n) => (n.title ? [["atm:" + n.atom, n.title]] : [])));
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
