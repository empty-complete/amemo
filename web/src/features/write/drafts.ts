// Черновики записи в localStorage: только удобство одного браузера; хранилище может быть недоступно.
import type { Draft } from "./proposal";

const PREFIX = "amemo.draft:";

export const draftKey = (mode: "new" | "edit", id: string | null) => `${PREFIX}${mode}:${id ?? "none"}`;

export function loadDraft(key: string): Draft | null {
  try {
    const v = window.localStorage.getItem(key);
    return v ? (JSON.parse(v) as Draft) : null;
  } catch {
    return null;
  }
}

export function saveDraft(key: string, d: Draft) {
  try {
    window.localStorage.setItem(key, JSON.stringify(d));
  } catch {
    // хранилище недоступно — черновик живёт до закрытия окна
  }
}

export function dropDraft(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // хранилище недоступно
  }
}

/** A draft left in this browser, as the sign-in screen lists it: the key, a name and the text to copy or download. */
export interface LeftDraft {
  key: string;
  name: string;
  text: string;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The text of a draft: the title as a heading, the summary and the body. A value that is not a draft is kept as is. */
export function draftText(raw: string): { name: string; text: string } {
  let d: Partial<Record<"label" | "summary" | "body", unknown>> | null = null;
  try {
    const v: unknown = JSON.parse(raw);
    if (v && typeof v === "object") d = v as Partial<Record<"label" | "summary" | "body", unknown>>;
  } catch {
    // not JSON: the stored text itself
  }
  if (!d) return { name: "", text: raw.trim() };
  const name = str(d.label);
  const text = [name && `# ${name}`, str(d.summary), str(d.body)].filter(Boolean).join("\n\n");
  return { name, text };
}

/** Every draft with text in this browser (keys amemo.draft:*); nothing is changed or removed. */
export function leftDrafts(): LeftDraft[] {
  const out: LeftDraft[] = [];
  try {
    const store = window.localStorage;
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      const { name, text } = draftText(store.getItem(key) ?? "");
      if (text) out.push({ key, name, text });
    }
  } catch {
    // хранилище недоступно — черновиков нет
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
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
