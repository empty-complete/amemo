import { apiFetch } from "../../api/auth";
import type { CaptureFile } from "./captureFileStore";

/** A capture owns its storage slot even when another capture opens in the same context. */
export interface QuickDraft {
  id: string;
  text: string;
  about: string | null;
  /** Records picked from the suggestions for @ and + / [[ tokens that are still in the text: their label → ref.
   * The text carries the tokens; this only remembers which record a picked label meant. The device copy holds a
   * single about reference (amemo/drafts.py): the context or the first picked @ record. */
  picked?: { ref: string; label: string; trigger: "mention" | "link" }[];
  /** Home drafts can be reopened only in the same vault and login. */
  homeScope?: string;
  files?: CaptureFile[];
  delivery?: "unconfirmed" | "published";
  /** held/ token of the generation this draft recovers: dropped once the base confirms this thought */
  recover?: string;
  privateRemoved?: boolean;
  /** Interface language when the capture opened: only for a text without letters (ui/lang textLang). The
   * thought's slot comes from its own letters, so switching the interface before saving changes nothing. */
  lang?: "ru" | "en";
}

const PREFIX = "amemo.capture:";

export function newQuickDraft(about: string | null, lang?: "ru" | "en"): QuickDraft {
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
    n.toString(16).padStart(8, "0"),
  ).join("");
  return { id, text: "", about, ...(lang ? { lang } : {}) };
}

export function storeQuickDraft(d: QuickDraft) {
  if (d.text.length || d.files?.length) localStorage.setItem(PREFIX + d.id, JSON.stringify(d));
  else localStorage.removeItem(PREFIX + d.id);
}

export function readQuickDrafts(): QuickDraft[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(PREFIX))
    .flatMap((key) => {
      try {
        const d = JSON.parse(localStorage.getItem(key) ?? "null") as QuickDraft | null;
        return d && PREFIX + d.id === key && typeof d.text === "string" ? [d] : [];
      } catch {
        return [];
      }
    });
}

// amemo.private._TAG uses Python's Unicode whitespace and case-insensitive "i".
// JS \s includes BOM and omits NEL and the four control separators.
const space = String.raw`[\p{White_Space}\u001c-\u001f]*`;
const privateTag = new RegExp(`<${space}(/${space})?pr[iİı]vate${space}>`, "giu");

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

export function publicDraftText(draft: QuickDraft | null): string {
  // A service redaction of our public copy means the editor cannot identify all private spans.
  return draft && !draft.privateRemoved ? publicText(draft.text) : "";
}

// --- drafts on the device (amemo/drafts.py, plan 2026-12-04-amemo-offline-capture) ---
// The service writes the draft with fsync into <AMEMO_STATE>/drafts and delivers any it still holds at its next
// start, so a stopped service, a crash or a lost response keeps the thought. A text with a private span never goes
// there: it stays in this browser until the person saves a public copy.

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

/** Write the draft durably through the service; resolves with the saved generation (`updated`) only after the
 * service answered "saved: device". */
export async function saveOnDevice(
  d: QuickDraft,
  slot: "ru" | "en",
  crystal?: string | null,
): Promise<string> {
  const res = await apiFetch(deviceUrl(d.id), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: d.text,
      slot,
      about: d.about ?? d.picked?.find((p) => p.trigger === "mention")?.ref ?? null,
      // the crystal chosen while writing: a delivery from the device lands there too
      ...(crystal ? { crystal } : {}),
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

/** A generation delivery kept on the device (held/): this vault's, with its text. */
export interface HeldDraft {
  id: string;
  text: string;
  file: string;
  state: string;
}

/** Held drafts of this vault (the service sends text only for those; private and foreign ones stay native). */
export async function readHeld(): Promise<HeldDraft[]> {
  const res = await apiFetch(
    `${typeof location === "undefined" ? "http://localhost" : location.origin}/api/v1/drafts`,
  );
  if (!res.ok) return [];
  const body = (await res.json()) as { drafts?: Partial<HeldDraft>[] };
  return (body.drafts ?? []).flatMap((d) =>
    typeof d.text === "string" && d.id && d.file?.startsWith("held/") && d.state
      ? [{ id: d.id, text: d.text, file: d.file, state: d.state }]
      : [],
  );
}

/** Drop one held generation by its token (after its thought is in the base, or when the person discards it). */
export async function dropHeld(file: string): Promise<void> {
  const id = file.slice("held/".length, "held/".length + 32);
  const res = await apiFetch(`${deviceUrl(id)}?file=${encodeURIComponent(file)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`device draft: HTTP ${res.status}`);
}
