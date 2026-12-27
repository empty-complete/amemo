// What a person types over a stored record, from the first letter until the page shows it saved. It lies in this
// browser with each letter, as the drafts before it (drafts.ts); new is that the page reads it, and that each way out
// of the editor ends it: the record never shows an old text without a word.
import { issueText } from "../../api/issues";
import { i18n } from "../../app/i18n";
import { same } from "../live/fields";
import { draftMark, dropDraft, loadDraft, newDraftId, saveDraft } from "./drafts";
import { type CheckIssue, type Draft, fromPayload, NEW_REF, type Template, toProposal } from "./proposal";
import { withSource } from "./source";

export type SessionState =
  /** Letters come; without an open editor: the window was closed over them. */
  | "typing"
  /** The editor is gone, the text is on its way to the service. */
  | "ended"
  /** The service has it; the page may still show the record as it was. */
  | "written"
  /** Left in a crystal that others see: nothing was sent. */
  | "held"
  /** The service did not take it, or gave no answer. */
  | "refused"
  /** Another changed the same place: the person compares. */
  | "apart"
  /** Typed beside a shared text («Вместе»), which is kept and shown by itself. */
  | "shared";

export interface Session {
  id: string;
  /** Who types: the text of another person is neither shown nor sent (authorOf). */
  by: string;
  /** The crystal of the record. */
  crystal: string | null;
  /** The revision the editor opened with. */
  base: { id: string; n: number } | null;
  /** The first and the last letter, ms. */
  began: number;
  at: number;
  state: SessionState;
  /** refused: the words after «Не сохранилось:»; none when there was no answer. */
  why?: string;
  /** written: the revision the service made, and the number it was written over. */
  written?: string;
  over?: number;
  /** written: the service took what stands in <private>…</private> out; the typed words go aside, not away. */
  hid?: true;
  /** «Исходник» as it was typed, while it is open or when it cannot be read. */
  source?: string;
}
/** What the page of the record knows about a text typed on it. */
export type SessionOf = Pick<Session, "by" | "crystal" | "base">;

/** On a page of a server the storage and the login. On the own amemo there is one person, and the name may change. */
export const authorOf = (session: { base: unknown; agent: unknown; role?: unknown }) =>
  session.role ? JSON.stringify([session.base, session.agent]) : "";

/** A letter was typed: the session goes on. One already written, or of another person, is over: a new one begins. */
export function touch(was: Session | undefined, of: SessionOf, state: SessionState = "typing"): Session {
  const at = Date.now();
  const goes = was && was.by === of.by && was.state !== "written" ? was : null;
  return { id: goes?.id ?? newDraftId(), ...of, began: goes?.began ?? at, at, state };
}

/** What became of the text left under this mark (drafts.draftMark). Its new mark, or null: a newer text lies there now,
 * and stays as it is. */
export function mark(
  key: string,
  was: string | null,
  now: Partial<Session>,
  words: Partial<Draft> = {},
): string | null {
  const draft = loadDraft(key);
  if (!draft?.session || draftMark(key) !== was) return null;
  saveDraft(key, { ...draft, ...words, session: { ...draft.session, ...now } });
  return draftMark(key);
}

const EDIT = "amemo.draft:edit:";
/** Texts that no record shows and nothing sends. */
const ASIDE = "amemo.aside:";

/** «Отменить» and ✕: the text goes from the record, not from this computer. The answer brings it back; false: a newer
 * one was typed there since, and this one stays aside. */
export function setAside(
  key: string,
  was: string | null,
  as: NonNullable<Draft["kept"]>["as"],
): (() => boolean) | null {
  const draft = loadDraft(key);
  if (!draft || draftMark(key) !== was) return null;
  const aside = `${ASIDE}${key.replace(EDIT, "")}:${draft.session?.id ?? newDraftId()}`;
  dropDraft(key, was);
  saveDraft(aside, { ...draft, kept: { as, at: Date.now() } });
  return () => {
    if (draftMark(key) !== null) return false;
    saveDraft(key, draft);
    dropDraft(aside);
    return true;
  };
}

/** The page has what the service made of the text: that revision, or a later one. */
export const arrived = (s: Session, saved: { revision: number; revision_id?: string | null }) =>
  s.state === "written" &&
  ((!!s.written && s.written === saved.revision_id) || saved.revision > (s.over ?? 0));

/** A text the record says by now is not kept over it any more. */
export function settle(key: string, saved: { revision: number; revision_id?: string | null }) {
  const was = draftMark(key);
  const s = loadDraft(key)?.session;
  if (!s || !arrived(s, saved)) return;
  if (s.hid) setAside(key, was, "private");
  else dropDraft(key, was);
}

type FormOf = (kind: string) => Template | undefined;

/** The draft with what stands in its «Исходник»; null: that cannot be read. */
export function asRead(d: Draft): Draft | null {
  if (d.session?.source === undefined) return d;
  try {
    return withSource(d, d.session.source);
  } catch {
    return null;
  }
}

/** The record with the typed text in it, as the page shows it. */
export function typedOver(d: Draft, base: Record<string, unknown>, formOf: FormOf): Record<string, unknown> {
  const form = formOf(d.kind);
  // the form of the kind is not here yet: without it a field has no place in the record
  return toProposal(form ? d : { ...d, values: {} }, form, { recordId: NEW_REF, base }).proposal.payload;
}

/** The spaces after a text, the kind of a line end and the way a letter is spelled in Unicode are not a change. */
const even = (v: unknown): unknown => {
  if (typeof v === "string") return v.normalize("NFC").replace(/\r\n?/g, "\n").trimEnd();
  if (Array.isArray(v)) return v.map(even);
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, even(x)])) : v;
};

/** Does a draft say anything the record it was begun from does not: a field, or a link picked in it (linked: the record
 * has that one already). Both go through the same form, so what a save adds by itself counts for neither. */
export function differs(
  left: Draft,
  base: Record<string, unknown>,
  formOf: FormOf,
  linked: (ref: string) => boolean,
): boolean {
  const draft = asRead(left);
  if (!draft) return true;
  if (Object.values(draft.links ?? {}).some((refs) => refs.length > 0)) return true;
  const text = draft.body.toLowerCase();
  const picks = Object.entries(draft.wiki ?? {});
  if (picks.some(([label, ref]) => text.includes(`[[${label}`) && !linked(ref))) return true;
  const sent = (d: Draft) =>
    even(toProposal(d, formOf(d.kind), { recordId: NEW_REF, base }).proposal.payload);
  const kind = String(base.kind ?? base.entity_class ?? "note");
  const untouched = fromPayload(base, formOf(kind), draft.target, i18n.language, draft.slots);
  return !same(sent(draft), sent(untouched));
}

const cut = (text: string) => {
  const signs = Array.from(text.trim());
  return signs.length > 80 ? `${signs.slice(0, 79).join("").trimEnd()}…` : signs.join("");
};
const sentence = (text: string) => cut((text.trim().split(/[.!?](?=\s|$)/)[0] ?? "").trim());
/** A name of several words starts with a small letter inside a line; «PDF» and the like stay as they are. */
const small = (text: string) =>
  /^\p{Lu}(?!\p{Lu})/u.test(text) ? text.charAt(0).toLocaleLowerCase(i18n.language) + text.slice(1) : text;
const capital = (text: string) => text.charAt(0).toLocaleUpperCase(i18n.language) + text.slice(1);

/** Why the service did not take the text, in the few words after «Не сохранилось:»; undefined: it did not answer. */
export function whyNot(issues: CheckIssue[], message: string, sent: Draft): string | undefined {
  if (!issues.length && message === i18n.t("region.offline")) return undefined;
  const broken = issues.filter((i) => i.severity === "violation");
  const at = (field: RegExp) => broken.some((i) => field.test(i.path ?? ""));
  const code = (c: string) => broken.some((i) => i.code === c);
  if (!sent.label.trim() && at(/^label/)) return i18n.t("session.why.title");
  if (!sent.body.trim() && at(/^body/)) return i18n.t("session.why.text");
  if (code("source_unresolved")) return i18n.t("session.why.source");
  if (code("kind_not_allowed")) return i18n.t("session.why.kind");
  const cause = broken[0] ?? issues[0];
  return small(sentence(cause ? issueText(cause) : message));
}

/** The red line for one who is elsewhere by now: which text, and why. */
export const notSaved = (title: string, why: string) =>
  title.trim()
    ? i18n.t("session.failed_title", { title: cut(title), why: capital(sentence(why)) })
    : i18n.t("session.refused", { why: small(sentence(why)) });

/** What the toast of a save says. seen: the crystal others see the text in; here: its record is on the screen. */
export function savedWords(title: string, { seen, here }: { seen?: string | null; here: boolean }): string {
  if (seen) return i18n.t("session.saved_seen", { crystal: seen });
  return here || !title.trim()
    ? i18n.t("session.saved")
    : i18n.t("session.saved_title", { title: cut(title) });
}

/** What of a waiting text needs a word on the page of its record. changed: the record is another by now; old: the same,
 * for a text that is not shown over it. */
export type Waits = "saving" | "held" | "refused" | "changed" | "closed" | "typed" | "old";

export interface SessionWords {
  /** The key of the sentence. */
  text: string;
  /** The one button: it opens the editor with the text, or the comparison. */
  act: "session.go_on" | "session.compare" | null;
  /** The round «!»: something is not as the person left it. */
  sign: boolean;
}

/** What the page knows beside the text itself. */
export interface Around {
  /** A text of the record is being sent, or waits for its time to undo; slow: for longer than one would wait. */
  way: "waits" | "going" | null;
  slow: boolean;
  /** It is certain that the text says more than the record: only then it gets a line. */
  news: boolean;
  /** The person may not write into the crystal any more. */
  closed: boolean;
}

/** Whether the page shows this text in the place of the stored one, and what its line says (null: no line). */
export function standing(
  draft: Draft,
  saved: { revision: number; revision_id?: string | null },
  { way, slow, news, closed }: Around,
): { shown: boolean; waits: Waits | null } {
  const s = draft.session;
  if (s?.state === "shared") return { shown: false, waits: null };
  if (s?.state === "written") return { shown: !arrived(s, saved), waits: null };
  const moved = !!draft.revision && draft.revision !== saved.revision;
  // a text of 0.1.0a19 has no time: over a newer record it would hide what another wrote since
  const shown = !!s || !moved;
  const say = (waits: Waits | null) => ({ shown, waits });
  if (way) return say(slow ? "saving" : null);
  if (!news) return say(null);
  if (!shown) return say("old");
  if (closed) return say("closed");
  // an «Исходник» that cannot be read is mended first: there is nothing to compare yet
  if ((moved && asRead(draft)) || s?.state === "apart") return say("changed");
  if (s?.state === "held" || s?.state === "refused") return say(s.state);
  return say("typed");
}

/** One line and one button for each state (✕ beside the button: «Убрать мой текст»). */
export function sessionLine(waits: Waits, why?: string): SessionWords {
  switch (waits) {
    case "saving":
      return { text: "session.saving", act: null, sign: false };
    case "held":
      return { text: "session.held", act: "session.go_on", sign: false };
    case "refused":
      return { text: why ? "session.refused" : "session.failed", act: "session.go_on", sign: true };
    case "changed":
      return { text: "session.changed", act: "session.compare", sign: true };
    case "closed":
      return { text: "session.closed", act: null, sign: true };
    case "typed":
      return { text: "session.typed", act: "session.go_on", sign: false };
    case "old":
      return { text: "session.old", act: "session.compare", sign: false };
  }
}
