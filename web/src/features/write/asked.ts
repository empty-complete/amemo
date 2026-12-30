// A record begun from a field of another text (fields.tsx, RefField). Both are typed and end apart, in any order, in
// two windows or hours later, and nothing writes into the asking text from outside. So the new record lays its
// address down in this browser when the service has it (amemo.made:<its draft>), and the asking text takes it: its
// editor while it is on the screen (RecordEditor), else its end (land.ts). Until then the field holds its name.
import { i18n } from "../../app/i18n";
import {
  ASIDE,
  draftMark,
  dropDraft,
  EDIT,
  keysOf,
  loadDraft,
  MADE,
  NEW,
  newDraftId,
  onTexts,
  ownDraftKey,
  saveDraft,
  saveText,
} from "./drafts";
import { type Asked, type Draft, emptyDraft, fieldsForKind, type Template } from "./proposal";
import "./i18n/load";

/** How long a text that ends waits for a record that ended in another window. */
export const ASKED_MS = 20_000;

const OWN = ownDraftKey("");
const placeOf = (key: string) => MADE + key.slice(OWN.length);

/** The record made of a text. by: who wrote it (drafts.authorOf). */
export interface Made {
  ref: string;
  label: string;
  by: string;
  at: number;
}

/** What lies there for the text that asked for the record typed under this key. */
export function laidDown(key: string): Made | null {
  try {
    const made = JSON.parse(draftMark(placeOf(key)) ?? "null") as Made | null;
    return made?.ref ? made : null;
  } catch {
    return null;
  }
}
export const layDown = (key: string, made: Omit<Made, "at">) =>
  saveText(placeOf(key), JSON.stringify({ ...made, at: Date.now() }));
export const takeAway = (key: string) => dropDraft(placeOf(key));

/** Where the text typed under this key lies while it is put away in «Черновики» (session.asideOf). */
export const laidAside = (key: string) => keysOf(ASIDE).find((x) => x.startsWith(`${ASIDE}${key}:`));

/** A new text with the name typed in a field; the answer: its key. kinds: those the field takes, none: any. */
export function beginText(name: string, kinds: string[], crystal?: string | null): string {
  const key = ownDraftKey(newDraftId());
  const wanted = { kinds, ...(crystal ? { crystal } : {}) };
  saveDraft(key, { ...emptyDraft(kinds[0]), label: name, wanted });
  return key;
}

export const withAsked = (draft: Draft, asked: Asked[]): Draft => ({
  ...draft,
  asked: asked.length ? asked : undefined,
});

/** The draft with this record in the field, as if the person had picked it there. */
export function withRef(draft: Draft, at: string, ref: string): Draft {
  const [, place, key = ""] = /^(values|links)\.(.+)$/.exec(at) ?? [];
  if (!place) return draft;
  const there = place === "links" ? draft.links?.[key] : draft.values[key];
  const refs = Array.isArray(there) ? there : [];
  if (refs.includes(ref)) return draft;
  const next = { [key]: [...refs, ref] };
  return place === "links"
    ? { ...draft, links: { ...draft.links, ...next } }
    : { ...draft, values: { ...draft.values, ...next } };
}

/** The draft with the records that are written by now, their names, and the texts they were made of; null: none is.
 * may: the field can be changed now. */
export function withMade(draft: Draft, by: string, may: (at: string) => boolean) {
  const labels: Record<string, string> = {};
  const taken: string[] = [];
  let next = draft;
  const waits = (draft.asked ?? []).filter((a) => {
    const made = laidDown(a.key);
    if (made?.by !== by || !may(a.at)) return true;
    next = withRef(next, a.at, made.ref);
    labels[made.ref] = made.label;
    taken.push(a.key);
    return false;
  });
  return taken.length ? { draft: withAsked(next, waits), labels, taken } : null;
}

/** What a record begun from a field came to. typed: it is still typed, or lies until somebody presses, also put away.
 * silent: nobody took it, and nobody refused it. gone: there is no text of it any more. */
export type Came =
  | { is: "made"; ref: string }
  | { is: "refused"; why?: string }
  | { is: "typed" | "silent" | "gone" };

/** null: it has ended and is on its way. */
export function cameOf(key: string, by: string): Came | null {
  const made = laidDown(key);
  if (made?.by === by) return { is: "made", ref: made.ref };
  const draft = loadDraft(key);
  // from «Черновики» it comes back to its place, and into the field after all
  if (!draft) return { is: laidAside(key) ? "typed" : "gone" };
  const s = draft.session;
  if (!s || s.by !== by) return { is: "typed" };
  if (s.state === "written") return s.made ? { is: "made", ref: s.made } : { is: "gone" };
  if (s.state === "refused") return { is: "refused", why: s.why };
  return s.state === "ended" ? null : { is: "typed" };
}

const tries = (key: string) => loadDraft(key)?.session?.silent?.times ?? 0;

/** The same once it is known. before: how many times nobody had answered. */
function awaited(key: string, by: string, before: number): Promise<Came> {
  return new Promise((done) => {
    let stop = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (came: Came) => {
      clearTimeout(timer);
      stop();
      done(came);
    };
    const look = () => {
      const came = cameOf(key, by) ?? (tries(key) > before ? ({ is: "silent" } as const) : null);
      if (came) end(came);
      return came;
    };
    if (look()) return;
    timer = setTimeout(() => end({ is: "typed" }), ASKED_MS);
    stop = onTexts(look);
  });
}

/** The same for a text that ends now: a record that has ended is waited for. hurry sends it, if it is of this window. */
export async function cameTo(key: string, by: string, hurry: () => Promise<unknown>): Promise<Came> {
  const now = cameOf(key, by);
  if (now) return now;
  const before = tries(key);
  await hurry();
  return awaited(key, by, before);
}

/** A name inside a line: it does not push the rest out, and its full stops do not end the sentence. */
const inside = (name: string) => {
  const signs = Array.from(name.trim().replace(/[.!?…]+(?=\s|$)/g, ""));
  return signs.length > 40 ? `${signs.slice(0, 39).join("").trimEnd()}…` : signs.join("");
};
export const noLink = ({ label }: Asked) => i18n.t("asked.no_link", { name: inside(label) });
export function missingFields(before: Draft, after: Draft, tell: (line: string) => void) {
  for (const a of before.asked ?? []) {
    if (!after.asked?.some((x) => x.key === a.key)) tell(i18n.t("asked.no_field", { name: inside(a.label) }));
  }
}
/** A change in the source takes the same fields as a change in the form. */
export function sourceFields(
  before: Draft,
  read: Draft,
  forms: Template[] | undefined,
  tell: (s: string) => void,
) {
  if (read.kind === before.kind || !before.asked?.length) return read;
  const form = forms?.find((x) => x.code === read.kind);
  if (!form) return read;
  const next = fieldsForKind(
    read,
    forms?.find((x) => x.code === before.kind),
    form,
  );
  missingFields(before, next, tell);
  return next;
}
export const notMade = ({ label }: Asked, why?: string) =>
  why
    ? i18n.t("asked.refused", { name: inside(label), why })
    : i18n.t("asked.waits", { name: inside(label) });

/** An address that no text waits for any more goes, and one that nobody took for so long. */
export function sweepMade(ms: number) {
  const texts = [EDIT, NEW, ASIDE].flatMap((of) => keysOf(of));
  const asked = new Set(texts.flatMap((key) => (loadDraft(key)?.asked ?? []).map((a) => a.key)));
  for (const place of keysOf(MADE)) {
    const key = OWN + place.slice(MADE.length);
    if (!asked.has(key) || Date.now() - (laidDown(key)?.at ?? 0) > ms) dropDraft(place);
  }
}
