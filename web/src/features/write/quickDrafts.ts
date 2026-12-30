import { apiFetch } from "../../api/auth";
import type { CaptureFile } from "./captureFileStore";
import { pastedField } from "./pasted";

/** A capture owns its storage slot even when another capture opens in the same context. */
export interface QuickDraft {
  id: string;
  text: string;
  about: string | null;
  /** Records picked from the suggestions for @ and + / [[ tokens that are still in the text: their label → ref.
   * The text carries the tokens; this only remembers which record a picked label meant. The device copy holds a
   * single about reference (amemo/drafts.py): the context or the first picked @ record. */
  picked?: { ref: string; label: string; trigger: "mention" | "link" }[];
  /** The pieces that were pasted into the text, not typed (pasted.ts). */
  pasted?: string[];
  /** Home drafts can be reopened only in the same vault and login. */
  homeScope?: string;
  files?: CaptureFile[];
  delivery?: "unconfirmed" | "published" | "queued";
  /** Chosen at the press, never taken from the page that later delivers the queue. */
  outbox?: {
    crystal: string | null;
    folder: string;
    markKind: string;
    found?: Named & { tags: string[] };
    generation?: string | null;
  };
  refused?: boolean;
  /** held/ token of the generation this draft recovers: dropped once the base confirms this thought */
  recover?: string;
  privateRemoved?: boolean;
  /** «Убрать» in «Черновики»: when, ms. It lies there for its week, and no field and no queue takes it. held: it is the
   * copy of a thought the device keeps; over: deleted, and only its «Отменить» still knows it. */
  away?: { at: number; held?: true; over?: true };
  /** Interface language when the capture opened: only for a text without letters (ui/lang textLang). The
   * thought's slot comes from its own letters, so switching the interface before saving changes nothing. */
  lang?: "ru" | "en";
  /** When the browser copy was last written (ISO-8601): the drafts list shows it. */
  updated?: string;
}

export const captureScope = (session: { base: unknown; agent: unknown }) =>
  JSON.stringify([session.base, session.agent]);

const PREFIX = "amemo.capture:";

/** The drafts this page has met in the browser's storage, deleted ones too. */
const met = new Set<string>();
/** The page had this draft here: a copy of it on the device tells nothing new. */
export const hadHere = (id: string) => met.has(id);

export function newQuickDraft(about: string | null, lang?: "ru" | "en"): QuickDraft {
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
    n.toString(16).padStart(8, "0"),
  ).join("");
  return { id, text: "", about, ...(lang ? { lang } : {}) };
}

// --- changes for the drafts list (features/drafts): this tab announces its writes, other tabs come as "storage" ---
const listeners = new Set<() => void>();
let announced = false;
function changed() {
  // after the caller's own follow-up writes (QuickWrite marks its current draft in sessionStorage next)
  if (announced) return;
  announced = true;
  queueMicrotask(() => {
    announced = false;
    for (const f of listeners) f();
  });
}
/** Call `f` after any change of the browser drafts, here or in another tab. */
export function onDraftsChange(f: () => void) {
  listeners.add(f);
  const other = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIX)) f();
  };
  window.addEventListener("storage", other);
  return () => {
    listeners.delete(f);
    window.removeEventListener("storage", other);
  };
}

/** Another window writes this draft, or has taken it away: a copied tab opens with the same one. */
export function onTaken(id: string, f: () => void) {
  const other = (e: StorageEvent) => {
    if (e.key === PREFIX + id) f();
  };
  window.addEventListener("storage", other);
  return () => window.removeEventListener("storage", other);
}

export function storeQuickDraft(d: QuickDraft) {
  met.add(d.id);
  let updated = new Date().toISOString();
  if (d.text.length || d.files?.length) {
    // the time of the last change of the thought: a new delivery state alone keeps it
    try {
      const was = JSON.parse(localStorage.getItem(PREFIX + d.id) ?? "null") as QuickDraft | null;
      if (was?.updated && was.text === d.text && JSON.stringify(was.files) === JSON.stringify(d.files))
        updated = was.updated;
    } catch {
      // an unreadable copy is replaced
    }
    localStorage.setItem(PREFIX + d.id, JSON.stringify({ ...d, updated }));
  } else localStorage.removeItem(PREFIX + d.id);
  changed();
  return updated;
}

export function dropQuickDraft(id: string) {
  localStorage.removeItem(PREFIX + id);
  changed();
}

/** Drafts open in a capture field of this tab: being typed, they stay out of the drafts list. */
const open = new Map<string, number>();
export function holdOpen(id: string) {
  open.set(id, (open.get(id) ?? 0) + 1);
  changed();
  return () => {
    const n = (open.get(id) ?? 1) - 1;
    if (n > 0) open.set(id, n);
    else open.delete(id);
    changed();
  };
}
export const isOpen = (id: string) => open.has(id);

/** Drafts whose saving runs. A field that opens meanwhile never takes one; an open draft alone may move from the field
 * of a page that leaves to the field of the next one. */
const sent = new Set<string>();
export function holdSent(id: string) {
  const release = holdOpen(id);
  sent.add(id);
  return () => {
    sent.delete(id);
    release();
  };
}
export const isSent = (id: string) => sent.has(id);

/** The home capture's current draft of this vault and login (QuickWrite keeps it for the tab). */
export function homeDraftId(scope: string): string | null {
  try {
    return sessionStorage.getItem(`amemo.home:${scope}`);
  } catch {
    return null;
  }
}

/** Where this tab keeps the generation (`updated`) of a draft's copy on the device: a deletion names exactly that. */
export const generationKey = (id: string) => `amemo.device-generation:${id}`;

/** Open a draft in the home capture field at its next start (the drafts list's "continue"). `copy`: the generation of
 * its copy on the device; the field forgets that copy when the text is emptied or goes with a file. */
export function continueInHome(id: string, scope: string, copy?: string | null) {
  try {
    sessionStorage.setItem(`amemo.home:${scope}`, id);
    sessionStorage.setItem(`amemo.continue:${scope}`, id);
    // the list may have been read before this tab wrote a later copy
    if (copy && copy > (sessionStorage.getItem(generationKey(id)) ?? ""))
      sessionStorage.setItem(generationKey(id), copy);
  } catch {
    // without session storage the capture field opens a new draft; the draft stays in the list
  }
  changed();
}
/** The draft the drafts list asked the home capture to open; the capture forgets it at its first write. */
export function continuedId(scope: string): string | null {
  try {
    return sessionStorage.getItem(`amemo.continue:${scope}`);
  } catch {
    return null;
  }
}

/** A browser draft of this vault and login; plain sheet drafts written before the binding belong to any. */
export function inCaptureScope(draft: QuickDraft, scope: string | undefined, sheet: boolean) {
  if (draft.homeScope) return draft.homeScope === scope;
  return sheet && !draft.files?.length; // Plain legacy sheet drafts have no vault binding.
}

export function readQuickDrafts(): QuickDraft[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(PREFIX))
    .flatMap((key) => {
      try {
        const d = JSON.parse(localStorage.getItem(key) ?? "null") as QuickDraft | null;
        if (!d || PREFIX + d.id !== key || typeof d.text !== "string") return [];
        met.add(d.id);
        return [d];
      } catch {
        return [];
      }
    });
}

/** Browser drafts, including the outbox, are excluded from the device replay. */
export function stillHere(): string[] {
  try {
    return readQuickDrafts().flatMap((d) => (d.delivery === "published" ? [] : [d.id]));
  } catch {
    return [];
  }
}

// amemo.private._TAG uses Python's Unicode whitespace and case-insensitive "i".
// JS \s includes BOM and omits NEL and the four control separators.
const space = String.raw`[\p{White_Space}\u001c-\u001f]*`;
const privateTag = new RegExp(`<${space}(/${space})?pr[iİı]vate${space}>`, "giu");

/** Before a model turn even a closing marker on its own counts (amemo.private.marked). */
export const privateMarker = (text: string) => !text.matchAll(privateTag).next().done;

/** Strip private spans as the service does, preserving unmatched closing tags as text. */
export function publicText(text: string): string {
  let from = 0;
  let depth = 0;
  const kept: string[] = [];
  for (const tag of text.matchAll(privateTag)) {
    if (tag[1]) {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0) from = tag.index + tag[0].length;
    } else {
      if (depth === 0) kept.push(text.slice(from, tag.index));
      depth += 1;
    }
  }
  if (!depth) kept.push(text.slice(from));
  return kept.join("");
}

/** Where the private spans are, tags included ([start, end) each): an unclosed span runs to the end. */
export function privateRanges(text: string): [number, number][] {
  let start = 0;
  let depth = 0;
  const out: [number, number][] = [];
  for (const tag of text.matchAll(privateTag)) {
    if (tag[1]) {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0) out.push([start, tag.index + tag[0].length]);
    } else {
      if (depth === 0) start = tag.index;
      depth += 1;
    }
  }
  if (depth) out.push([start, text.length]);
  return out;
}

/** A text or a record with something in <private>…</private>: the service takes it out without a word when it joins. */
export const hasPrivate = (value: object) => privateRanges(JSON.stringify(value)).length > 0;

export function publicDraftText(draft: QuickDraft | null): string {
  // A service redaction of our public copy means the editor cannot identify all private spans.
  return draft && !draft.privateRemoved ? publicText(draft.text) : "";
}

// --- drafts on the device (amemo/drafts.py, plan 2026-12-04-amemo-offline-capture) ---
// The service writes the draft with fsync into <AMEMO_STATE>/drafts and delivers a saved thought it still holds at its
// next start or when a page loads, so a stopped service, a crash or a lost response keeps it; a page leaves out the
// drafts its own browser still holds (stillHere). A text still being typed goes there with the mark `typing`: it is kept
// and stays a draft. A text with a private span never goes there: it stays in this browser until the person saves a
// public copy.

/** Where the open draft is: the durable write is running, done, or failed. */
export type DeviceState = "saving" | "device" | "failed";

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The same thought replays with the same key (amemo/drafts.py key); an edited text gets a new one. */
export async function deliveryKey(id: string, text: string, files?: readonly CaptureFile[]): Promise<string> {
  if (files?.length) {
    const manifest = files.map(({ id, role, page, quote }) =>
      role === "source" ? [id, role, page ?? "", quote ?? ""] : [id, role],
    );
    return `draft-files:${id}:${(await sha256Hex(JSON.stringify([text, manifest]))).slice(0, 32)}`;
  }
  return `draft:${id}:${(await sha256Hex(text)).slice(0, 16)}`;
}

const deviceUrl = (id: string) =>
  `${typeof location === "undefined" ? "http://localhost" : location.origin}/api/v1/drafts/${id}`;

/** The records a saved thought names: `about` in the order of its submission, `links` — the targets of [[…]]. */
export type Named = { about: string[]; links: string[] };

/** Write the draft durably through the service; resolves with the saved generation (`updated`) only after the
 * service answered "saved: device". `saved`: the person saved the thought, and the copy names the same records as its
 * submission, so a delivery from the device is the same batch; without it the copy stays a draft (`typing`). */
export async function saveOnDevice(
  d: QuickDraft,
  slot: "ru" | "en",
  crystal: string | null | undefined,
  saved?: Named,
): Promise<string> {
  const [about, ...also] = saved?.about ?? [
    d.about ?? d.picked?.find((p) => p.trigger === "mention")?.ref ?? null,
  ];
  const res = await apiFetch(deviceUrl(d.id), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: d.text,
      slot,
      about: about ?? null,
      ...(also.length ? { also } : {}),
      ...(saved?.links.length ? { links: saved.links } : {}),
      // the crystal chosen while writing: a delivery from the device lands there too
      ...(crystal ? { crystal } : {}),
      ...pastedField(d.text, d.pasted),
      ...(saved ? {} : { typing: true }),
    }),
  });
  if (!res.ok) throw new Error(`device draft: HTTP ${res.status}`);
  const body = (await res.json()) as { saved?: string; updated?: string };
  if (body.saved !== "device" || !body.updated)
    throw new Error("device draft: the service did not confirm the write");
  return body.updated;
}

/** Forget the device copy this editor saved (after the base confirmed it, or when the text became private or
 * empty). The service deletes only that generation: a newer save by another editor stays (409). */
export async function forgetOnDevice(id: string, updated: string): Promise<void> {
  const res = await apiFetch(`${deviceUrl(id)}?updated=${encodeURIComponent(updated)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404 && res.status !== 409)
    throw new Error(`device draft: HTTP ${res.status}`);
}

/** A draft on the device (GET /drafts): text only for this vault's drafts without a private span. */
export interface DeviceDraft {
  id: string;
  text?: string;
  slot?: "ru" | "en";
  about?: string | null;
  /** The places of the pasted pieces, [from, to) in characters. */
  pasted?: number[][];
  file: string;
  state: string;
  updated: string | null;
}

/** A generation delivery kept on the device (held/): this vault's, with its text. */
export type HeldDraft = DeviceDraft & { text: string };

/** Every draft on the device; none where the service keeps no drafts for this person (403 on a shared service). */
export async function readDevice(): Promise<DeviceDraft[]> {
  const res = await apiFetch(
    `${typeof location === "undefined" ? "http://localhost" : location.origin}/api/v1/drafts`,
  );
  if (!res.ok) return [];
  const body = (await res.json()) as { drafts?: Partial<DeviceDraft>[] };
  return (body.drafts ?? []).flatMap((d) =>
    d.id && d.file && d.state
      ? [
          {
            id: d.id,
            file: d.file,
            state: d.state,
            updated: d.updated ?? null,
            slot: d.slot,
            about: d.about,
            pasted: d.pasted,
            ...(typeof d.text === "string" ? { text: d.text } : {}),
          },
        ]
      : [],
  );
}

export const isHeld = (d: DeviceDraft): d is HeldDraft =>
  typeof d.text === "string" && d.file.startsWith("held/");

/** Drop one held generation by its token (after its thought is in the base, or when the person discards it). */
export async function dropHeld(file: string): Promise<void> {
  const id = file.slice("held/".length, "held/".length + 32);
  const res = await apiFetch(`${deviceUrl(id)}?file=${encodeURIComponent(file)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`device draft: HTTP ${res.status}`);
}
