// Черновики записи в localStorage: только удобство одного браузера; хранилище может быть недоступно или полно, тогда
// текст живёт в этом окне до его закрытия.
import { useMemo, useSyncExternalStore } from "react";
import type { Draft } from "./proposal";

const PREFIX = "amemo.draft:";

export const draftKey = (mode: "new" | "edit", id: string | null) => `${PREFIX}${mode}:${id ?? "none"}`;

/** A new record with a draft of its own («В запись», a second text for one place): /new?draft=<id> opens it. */
const OWN = draftKey("new", "quote:");
export const ownDraftKey = (id: string) => `${OWN}${id}`;
/** Such an id as routes/new.tsx lets in; crypto.randomUUID is not there on a server page over plain http. */
export const newDraftId = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(16).padStart(8, "0")).join("");

/** The key of this person's text over a stored record. Two people of one browser do not write over each other: where the
 * place holds the text of another, the own one has a key of its own (by: Session.by). */
export function editKeyOf(ref: string, by: string | null): string {
  const key = draftKey("edit", ref);
  if (!by) return key;
  const left = loadDraft(key)?.session;
  return draftMark(`${key}:${by}`) !== null || (left && left.by !== by) ? `${key}:${by}` : key;
}

/** Editors open with unsaved text (spec «Сейчас»: the server page does not go to the sign-in while one is open). */
const unsaved = new Set<() => boolean>();
/** An open editor says, when asked, whether its text is unsaved; the returned call forgets it. */
export function holdSignIn(dirty: () => boolean): () => void {
  unsaved.add(dirty);
  return () => unsaved.delete(dirty);
}
export const editorUnsaved = () => [...unsaved].some((dirty) => dirty());

/** Drafts the browser did not take, by key: newer than what may still lie in the storage under the same key. */
const held = new Map<string, string>();

/** Pages that show a draft: told when one changes here, or in another window of this browser. */
const subs = new Set<() => void>();
const emit = () => {
  for (const s of subs) s();
};
const subscribe = (fn: () => void) => {
  const elsewhere = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIX)) fn();
  };
  subs.add(fn);
  window.addEventListener("storage", elsewhere);
  return () => {
    subs.delete(fn);
    window.removeEventListener("storage", elsewhere);
  };
};

const parse = (v: string | null): Draft | null => {
  try {
    return v ? (JSON.parse(v) as Draft) : null;
  } catch {
    return null;
  }
};

export const loadDraft = (key: string): Draft | null => parse(draftMark(key));

/** The draft under a key as it is now, with its mark (draftMark); null: nothing is asked for. */
export function useDraft(key: string | null): { draft: Draft | null; mark: string | null } {
  const mark = useSyncExternalStore(
    subscribe,
    () => (key ? draftMark(key) : null),
    () => null,
  );
  const draft = useMemo(() => parse(mark), [mark]);
  return { draft, mark };
}

/** Whether a text lies there that waits for its record; one beside a shared text does not. Only yes or no: who asks is
 * not drawn anew with each letter. */
export function useWaiting(key: string | null): boolean {
  const waits = () => {
    const left = key ? loadDraft(key) : null;
    return !!left && left.session?.state !== "shared";
  };
  return useSyncExternalStore(subscribe, waits, () => false);
}

export function saveDraft(key: string, d: Draft) {
  const text = JSON.stringify(d);
  try {
    window.localStorage.setItem(key, text);
    held.delete(key);
  } catch {
    held.set(key, text);
  }
  emit();
}

/** Another text lies under the key of its place: this one gets a draft of its own that remembers the place. */
export function saveBeside(key: string, d: Draft): string {
  const id = newDraftId();
  saveDraft(ownDraftKey(id), { ...d, beside: key });
  return id;
}

/** The drafts put aside from this key by saveBeside: nothing else in the interface would show them. */
export function draftsBeside(key: string): { id: string; draft: Draft }[] {
  let stored: string[] = [];
  try {
    stored = Object.keys(window.localStorage);
  } catch {
    // хранилище недоступно — только черновики этого окна
  }
  const own = [...new Set([...stored, ...held.keys()])].filter((k) => k.startsWith(OWN));
  return own.sort().flatMap((k) => {
    const draft = loadDraft(k);
    return draft?.beside === key ? [{ id: k.slice(OWN.length), draft }] : [];
  });
}

/** The draft as it lies in the browser, or in this window: what dropDraft compares. */
export function draftMark(key: string): string | null {
  const text = held.get(key);
  if (text !== undefined) return text;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** mark: only the draft that was sent (draftMark); a newer text typed under the same key meanwhile stays. */
export function dropDraft(key: string, mark?: string | null) {
  if (mark !== undefined && draftMark(key) !== mark) return;
  held.delete(key);
  try {
    window.localStorage.removeItem(key);
  } catch {
    // хранилище недоступно
  }
  emit();
}

/** A draft left in this browser, as the sign-in screen lists it: the key, a name and the text to copy or download. */
export interface LeftDraft {
  key: string;
  name: string;
  text: string;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" ? String(v) : "");

/** A value of a form field as one line: a list, a text, a quantity with its unit or a period. */
function valueText(v: unknown): string {
  if (Array.isArray(v)) return v.map(str).filter(Boolean).join(", ");
  if (!v || typeof v !== "object") return str(v) || num(v);
  const o = v as Record<string, unknown>;
  if ("from" in o || "to" in o) return [str(o.from), str(o.to)].filter(Boolean).join(" – ");
  const range = [num(o.lower_bound), num(o.upper_bound)].filter(Boolean).join("…");
  const amount = num(o.amount) || range || str(o.value_text);
  return amount ? [amount, str(o.unit)].filter(Boolean).join(" ") : "";
}

/** Something is typed in a draft of a new record; «О чём» comes from the page it was begun on. */
export const hasText = (d: Draft | null) =>
  !!d &&
  (!!(str(d.label) || str(d.summary) || str(d.body)) ||
    !!(d.sources?.length || d.extra?.length) ||
    Object.entries(d.values ?? {}).some(([k, v]) => k !== "about" && !!valueText(v)));

/** The text of a draft: the title as a heading, the summary, the body, then the fields that are not empty
 * («название: значение») and each source (its quote and its file). A value that is not a draft is kept as is. */
export function draftText(raw: string): { name: string; text: string } {
  let d: Record<string, unknown> | null = null;
  try {
    const v: unknown = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) d = v as Record<string, unknown>;
  } catch {
    // not JSON: the stored text itself
  }
  if (!d) return { name: "", text: raw.trim() };
  const name = str(d.label);
  // left in «Исходник»: what was typed there is the newer text, and may be one that cannot be read
  const source = str((d.session as { source?: unknown } | undefined)?.source);
  if (source) return { name, text: source };
  const values = Object.entries((d.values ?? {}) as Record<string, unknown>).map(([k, v]) => {
    const t = valueText(v);
    return t && `${k}: ${t}`;
  });
  const extra = ((Array.isArray(d.extra) ? d.extra : []) as Record<string, unknown>[]).map((x) => {
    const t = str(x?.value);
    return t && `${str(x?.label) || str(x?.property)}: ${t}`;
  });
  const sources = ((Array.isArray(d.sources) ? d.sources : []) as Record<string, unknown>[]).map((x) =>
    [str(x?.quote) && `«${str(x?.quote)}»`, str(x?.object_name) || str(x?.identifier)]
      .filter(Boolean)
      .join(" — "),
  );
  const fields = [...values, ...extra, ...sources].filter(Boolean).join("\n");
  const text = [name && `# ${name}`, str(d.summary), str(d.body), fields].filter(Boolean).join("\n\n");
  return { name, text };
}

/** A draft the record has already, or one the person took back («Отменить», ✕): nobody looks for it. */
const settled = (raw: string) => {
  const d = parse(raw);
  return !!d && (d.session?.state === "written" || !!d.kept);
};

/** Quick capture drafts (features/write/quickDrafts.ts) lie under their own prefix. */
const CAPTURE = "amemo.capture:";

/** The unsent shared text of a record (features/live/kept.ts), on the server page in this browser alone. */
const SHARED = "amemo.live.kept:";

/** The name and the live text of a shared one; no text: nothing to offer. */
function sharedText(raw: string): { name: string; text: string } {
  try {
    const kept = JSON.parse(raw) as { payload?: Record<string, unknown>; slot?: unknown } | null;
    const filled = (v: unknown) => {
      const all = typeof v === "string" ? [v] : Object.values(v ?? {});
      return all.map(str).filter(Boolean);
    };
    const body = kept?.payload?.body as Record<string, unknown> | undefined;
    const name = filled(kept?.payload?.label)[0] ?? "";
    const text = str(body?.[str(kept?.slot)]) || (filled(body)[0] ?? "");
    return { name, text: text && [name && `# ${name}`, text].filter(Boolean).join("\n\n") };
  } catch {
    return { name: "", text: "" };
  }
}

/** Every draft with text in this browser: unsent captures (amemo.capture:*, newest first, the name is the first
 * line), record drafts (amemo.draft:*) and unsent shared texts. A capture already published is not left behind.
 * A text the browser did not take is listed while its window is open. Nothing is changed. */
export function leftDrafts(): LeftDraft[] {
  const captures: (LeftDraft & { updated: string })[] = [];
  const records: LeftDraft[] = [];
  const record = (key: string, { name, text }: { name: string; text: string }) => {
    if (text) records.push({ key, name, text });
  };
  const own = (key: string, raw: string) => {
    if (!settled(raw)) record(key, draftText(raw));
  };
  for (const [key, raw] of held) own(key, raw);
  try {
    const store = window.localStorage;
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(CAPTURE)) {
        let c: { text?: unknown; delivery?: unknown; updated?: unknown } = {};
        try {
          c = JSON.parse(store.getItem(key) ?? "{}") ?? {};
        } catch {
          // an unreadable copy has no text to offer
        }
        const text = str(c.text);
        if (!text || c.delivery === "published") continue;
        captures.push({ key, name: text.split("\n")[0]?.trim() ?? "", text, updated: str(c.updated) });
      } else if (key?.startsWith(PREFIX)) {
        if (!held.has(key)) own(key, store.getItem(key) ?? "");
      } else if (key?.startsWith(SHARED)) record(key, sharedText(store.getItem(key) ?? ""));
    }
  } catch {
    // хранилище недоступно — только черновики этого окна
  }
  captures.sort((a, b) => b.updated.localeCompare(a.updated));
  records.sort((a, b) => a.key.localeCompare(b.key));
  return [...captures.map(({ updated: _u, ...c }) => c), ...records];
}

/** A file name for a downloaded draft: its name without the signs file systems refuse. */
export const draftFile = (name: string) =>
  `${
    name
      .replace(/[\\/:*?"<>|\s]+/g, " ")
      .trim()
      .slice(0, 60)
      .trim() || "amemo-draft"
  }.md`;
