import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";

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

export function renderedRange(root: HTMLElement, text: string, selection: Selection | null) {
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const quote = range.toString();
  if (!quote) return null;
  let from: number;
  if (root.textContent === text || root.textContent === text + "\n") {
    const prefix = range.cloneRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(range.startContainer, range.startOffset);
    from = prefix.toString().length;
  } else {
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
export function attachLaunch(owner: string, key: string) {
  const entries = launches.get(owner);
  if (!entries) return;
  launches.delete(owner);
  updateDraft(key, { scoped: true, entries });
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
      e.kind === "source" ||
      e.kind === "document" ||
      (records && (e.kind === "graph" || e.kind === "draft")),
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
