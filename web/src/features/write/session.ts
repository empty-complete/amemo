// What a person types over a stored record, from the first letter until the page shows it saved. It lies in this
// browser with each letter, as the drafts before it (drafts.ts); new is that the page reads it, and that each way out
// of the editor ends it: the record never shows an old text without a word.
import { issueText } from "../../api/issues";
import { i18n } from "../../app/i18n";
import { same } from "../live/fields";
import {
  ASIDE,
  draftMark,
  dropDraft,
  EDIT,
  loadDraft,
  NEW,
  newDraftId,
  saveBeside,
  saveDraft,
} from "./drafts";
import { HAND } from "./hands";
import {
  type CheckIssue,
  type Draft,
  type FieldIssues,
  fromPayload,
  type LaidAs,
  NEW_REF,
  type Template,
  toProposal,
  typedBeside,
} from "./proposal";
import { withSource } from "./source";
import type { Batch } from "./submitQueue";

export type SessionState =
  /** Letters come; without an open editor: the window was closed over them. */
  | "typing"
  /** The editor is gone, the text is on its way to the service, and stays so while there is no answer. */
  | "ended"
  /** The service has it; the page may still show the record as it was. */
  | "written"
  /** Left in a crystal that others see: nothing was sent. */
  | "held"
  /** The service did not take it. */
  | "refused"
  /** Another changed the same place: the person joins the two. */
  | "apart"
  /** Typed beside a shared text («Писать вместе»), which is kept and shown by itself. */
  | "shared";

export interface Session {
  id: string;
  /** Who types: the text of another person is neither shown nor sent (drafts.authorOf). */
  by: string;
  /** The crystal of the record. */
  crystal: string | null;
  /** The revision the editor opened with. */
  base: { id: string; n: number } | null;
  /** The first and the last letter, ms. */
  began: number;
  at: number;
  state: SessionState;
  /** Accepted in reading. A new letter (touch) clears the mark. */
  voice?: true;
  /** Grows with each letter: a newer text of the same session is told by it. */
  n?: number;
  /** The window it is typed in, or was sent from (hands.ts). */
  hand?: string;
  /** What went out while its answer is not known: the very same goes again under its key, before later letters. */
  sent?: { key: string; body: Batch };
  /** Nobody answered: how many times, and when the last one was. away: the server of the crystal was not there. */
  silent?: { times: number; at: number; away?: true };
  /** The person put another text in the place of the one it was typed over (underDeed.ts): it waits to be joined. */
  replaced?: true;
  /** refused: the words after «Не записалось:», and what is wrong at which field. */
  why?: string;
  issues?: FieldIssues;
  /** written: the revision the service made, and the number it was written over. */
  written?: string;
  over?: number;
  /** written: the service took what stands in <private>…</private> out; the typed words go aside, not away. */
  hid?: true;
  /** The text comes from the room of a shared one: it may have letters of others, and goes out without the
   * signature of its author. held: the pencil goes back into that room; others: somebody stayed there. */
  room?: { id: string; others?: boolean };
  /** The server said that it has no such record any more: the list of crystals does not know it. */
  gone?: true;
  /** A new record: where it was begun, for a send that has no page any more. */
  begun?: Begun;
  /** written, of a new record: the address it got. */
  made?: string;
  /** «Исходник» as it was typed, while it is open or when it cannot be read. */
  source?: string;
}
/** The place of a new record: its folder ("" is the root, none: that of the settings), the record it is written beside. */
export interface Begun {
  folder?: string;
  related?: string;
}
/** What the page of the record knows about a text typed on it. */
export type SessionOf = Pick<Session, "by" | "crystal" | "base" | "begun">;

/** A letter was typed: the session goes on. One already written, or of another person, is over: a new one begins. */
export function touch(was: Session | undefined, of: SessionOf, state: SessionState = "typing"): Session {
  const at = Date.now();
  const goes = was && was.by === of.by && was.state !== "written" ? was : null;
  const n = (goes?.n ?? 0) + 1;
  return {
    id: goes?.id ?? newDraftId(),
    ...of,
    began: goes?.began ?? at,
    at,
    state,
    n,
    hand: HAND,
    sent: goes?.sent,
    ...(goes?.replaced ? { replaced: true } : {}),
    ...(goes?.room ? { room: { id: goes.room.id } } : {}),
  };
}

/** The key the service knows this text by: a text sent twice under it is written once. */
export const keyOf = (s: Session) => `edit:${s.id}:${s.n ?? 0}`;

/** Notes what became of a text: of that very one, up to its last letter. False: a newer text lies there, or it is typed
 * in another window by now, and stays as it is. */
export function note(key: string, was: Session, now: Partial<Session>, words: Partial<Draft> = {}): boolean {
  const draft = loadDraft(key);
  if (!draft?.session || !sameText(draft.session, was)) return false;
  saveDraft(key, { ...draft, ...words, session: { ...draft.session, ...now } });
  return true;
}

/** No letter came, and no other window has taken it. */
export const sameText = (a: Session, b: Session) => a.id === b.id && a.n === b.n && a.hand === b.hand;

/** The editor opens on this text: from now on it is typed in this window, and nothing sends it by itself. */
export function takeUp(key: string) {
  const draft = loadDraft(key);
  const s = draft?.session;
  if (!draft || !s || s.state === "written" || s.state === "shared") return;
  const state = s.state === "ended" ? "typing" : s.state;
  if (s.hand !== HAND || s.state !== state)
    saveDraft(key, { ...draft, session: { ...s, state, hand: HAND, silent: undefined } });
}

/** Leaving never sends it while no letter comes: a text of 0.1.0a19, one that was refused, one that is to be joined. */
export const onlyPressed = (d: Draft) =>
  !d.session || ["refused", "apart", "shared"].includes(d.session.state);

/** The key of a text put aside: with the place it lay at. */
export const asideOf = (key: string, id: string) => `${ASIDE}${key.replace(EDIT, "")}:${id}`;

/** Brings a text back that was put aside; false: a newer one was typed there since, and this one stays where it lies
 * (key). */
export type Back = (() => boolean) & { key: string };

/** «Отменить» and «Убрать»: the text goes from the record, not from this computer. */
export function setAside(key: string, was: string | null, as: LaidAs): Back | null {
  const draft = loadDraft(key);
  if (!draft || draftMark(key) !== was) return null;
  // a new record has nothing to lie aside from: what nobody threw away goes on as a draft of its own
  const goes = key.startsWith(NEW) && as !== "removed";
  dropDraft(key, was);
  const aside = goes ? saveBeside(key, draft) : asideOf(key, draft.session?.id ?? newDraftId());
  if (!goes) saveDraft(aside, { ...draft, kept: { as, at: Date.now() } });
  const back = () => {
    if (draftMark(key) !== null) return false;
    saveDraft(key, draft);
    dropDraft(aside);
    return true;
  };
  return Object.assign(back, { key: aside });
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

/** Does a draft say anything the record it was begun from does not: a field, what was typed beside it, a record begun
 * from a field, or a link picked in the text (linked: the record has that one already). Both go through the same form,
 * so what a save adds by itself counts for neither. */
export function differs(
  left: Draft,
  base: Record<string, unknown>,
  formOf: FormOf,
  linked: (ref: string) => boolean,
): boolean {
  const draft = asRead(left);
  if (!draft || typedBeside(draft) || draft.asked?.length) return true;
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
/** What the check said, as a sentence of its own: «Нет названия.» */
export const asSentence = (text: string) => capital(text.trim()).replace(/([^.!?…])$/, "$1.");

/** Why the service did not take the text, in the few words after «Не записалось:»; undefined: it did not answer. */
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

/** What a window that is gone left typed is saved: one by its name, several by their number. */
export const keptWords = (titles: string[]) =>
  titles.length === 1 && titles[0]?.trim()
    ? i18n.t("session.kept_title", { title: cut(titles[0]) })
    : i18n.t("session.kept", { n: titles.length });

/** The text was not sent, and its page is left. */
export const heldWords = (title: string) =>
  title.trim() ? i18n.t("session.held_left", { title: cut(title) }) : i18n.t("session.held");

/** What the toast of a save says. seen: the crystal others see the text in; here: its record is on the screen. */
export function savedWords(title: string, { seen, here }: { seen?: string | null; here: boolean }): string {
  if (seen) return i18n.t("session.saved_seen", { crystal: seen });
  return here || !title.trim()
    ? i18n.t("session.saved")
    : i18n.t("session.saved_title", { title: cut(title) });
}

/** Why one may not write there any more: the access is over, only reading is left, or the record is gone. */
export type Lost = "closed" | "read_only" | "record_closed";

/** What the state of the crystal says of it (team/state.ts, WriteGate). may: this person writes at all. */
export function lostBy(gate: string | null | undefined, may = true): Lost | null {
  if (gate === "revoked" || gate === "detached") return "closed";
  return gate === "reader" || !may ? "read_only" : null;
}

/** The sentence under the mark of a lost right. */
export const lostWords = (lost: Lost, crystal: string | undefined) =>
  crystal ? i18n.t(`session.lost_why.${lost}`, { crystal }) : i18n.t("session.lost_why.kept");

/** What of a waiting text needs a word on the page of its record. offline, signin, failed: nobody answered, and it goes
 * again by itself. changed: the record is another by now; old: the same, for a text that is not shown over it. full:
 * the browser did not take it, and it goes with the window. */
export type Waits =
  | "saving"
  | "offline"
  | "signin"
  | "failed"
  | "held"
  | "refused"
  | "changed"
  | "closed"
  | "typed"
  | "old"
  | "full";

/** What the one button of a line does: go sends the text as it is, open opens its editor, join joins it with the text
 * saved meanwhile. */
export type Act = "go" | "open" | "join" | "signin" | "own" | "copy";

export interface SessionWords {
  /** The key of the sentence. */
  text: string;
  /** The key of the word on the button, and what it does. */
  act: { word: string; does: Act } | null;
  /** Yellow: something is not as the person left it. */
  sign: boolean;
  /** The key of the sentence under the small mark. */
  why?: string;
  /** ✕ «Убрать мой текст»: not for a text that goes by itself. */
  drop: boolean;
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
  /** It is typed in a window that is open: in another one, or on a tab of amemo behind this one. */
  lives: boolean;
  /** Why nobody answers, when that is known. */
  lost: "offline" | "signin" | null;
  /** It lies in this window alone. */
  full: boolean;
}

/** Whether the page shows this text in the place of the stored one, and what its line says (null: no line). */
export function standing(
  draft: Draft,
  saved: { revision: number; revision_id?: string | null },
  { way, slow, news, closed, lives, lost, full }: Around,
): { shown: boolean; waits: Waits | null } {
  const s = draft.session;
  if (s?.state === "shared") return { shown: false, waits: null };
  if (s?.state === "written") return { shown: !arrived(s, saved), waits: null };
  const moved = !!draft.revision && draft.revision !== saved.revision;
  // a text of 0.1.0a19 has no time: over a newer record it would hide what another wrote since
  const shown = !!s || !moved;
  const say = (waits: Waits | null) => ({ shown, waits });
  const silent = s?.state === "ended" && !!s.silent;
  if (way) return say(slow || silent ? "saving" : null);
  if (lives || !(news || silent)) return say(null);
  // a joining would go to the place that is closed: the deeds of a lost right come first
  if (closed) return say("closed");
  if (!shown) return say("old");
  if (silent && !full) return say(lost ?? "failed");
  // an «Исходник» that cannot be read is mended first: there is nothing to compare yet
  if (((moved && asRead(draft)) || s?.state === "apart") && !silent) return say("changed");
  if (s?.state === "refused") return say("refused");
  if (full) return say("full");
  return say(s?.state === "held" ? "held" : "typed");
}

/** One line and one button for each state. seen: others see the crystal, and what is written there is sent to them.
 * server: a page of a server, where nobody has a crystal of their own. */
export function sessionLine(waits: Waits, why?: string, at = { seen: false, server: false }): SessionWords {
  const save = { word: at.seen ? "session.send" : "session.save", does: "go" } as const;
  const again = { word: "session.again", does: "go" } as const;
  const compare = { word: "session.compare", does: "join" } as const;
  switch (waits) {
    case "saving":
      return { text: "session.saving", act: null, sign: false, drop: false };
    case "offline":
      return { text: "session.offline", why: "session.offline_why", act: null, sign: false, drop: false };
    case "signin": {
      const act = { word: "session.sign_in", does: "signin" } as const;
      return { text: "session.signin", act, sign: false, drop: false };
    }
    case "failed":
    case "typed":
      return {
        text: "session.failed",
        why: "drafts.why.silent",
        act: again,
        sign: true,
        drop: waits === "typed",
      };
    case "full":
      return { text: "session.full", act: save, sign: true, drop: false };
    case "held":
      return { text: "session.held", act: save, sign: false, drop: true };
    case "refused": {
      const act = { word: "session.fix", does: "open" } as const;
      return {
        text: "session.not_saved",
        why: why ? undefined : "drafts.why.rejected",
        act,
        sign: true,
        drop: true,
      };
    }
    case "changed":
      return { text: "session.changed", act: compare, sign: true, drop: true };
    case "closed": {
      const own = { word: "session.own", does: "own" } as const;
      const copy = { word: "session.copy", does: "copy" } as const;
      return { text: "session.lost", act: at.server ? copy : own, sign: true, drop: true };
    }
    case "old":
      return { text: "session.mine", why: "session.mine_why", act: compare, sign: true, drop: true };
  }
}
