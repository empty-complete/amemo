// The end of a typed text, outside of its page. Whatever ends it (the pencil, a link, a closed tab, the next start of
// amemo, the button of its line), it goes to the service from here, and what became of it is noted in the text itself.
//
// Where the text lies at every moment: in this browser under its record (amemo.draft:edit:<record>), from the first
// letter until the page has read the record that holds it. Only three deeds take it from there: the service has it
// and the record was read again (settle), it says no more than the record, or the person took it back; then it lies
// under amemo.aside:<record>:<session>. What went out without an answer lies beside it in session.sent, and the very
// same goes again under the same key: a text is written once, however often it is sent. A browser that is full leaves
// it in this window, and its line says so. A new record goes the same way from amemo.draft:new:<its draft> (landNew).
import type { QueryClient } from "@tanstack/react-query";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError, problemText } from "../../api/errors";
import { q } from "../../api/queries";
import { teamQ } from "../../api/queries/team";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { writeGate } from "../team/state";
import { deviationPacket, nameOf } from "../team-work/deviation";
import { readRecord } from "./afterOwnSaves";
import { cameTo, layDown, noLink, notMade, sourceFields, takeAway, withAsked, withRef } from "./asked";
import {
  authorOf,
  draftMark,
  dropDraft,
  EDIT,
  hasText,
  idOf,
  keysOf,
  loadDraft,
  NEW,
  refOf,
  saveDraft,
} from "./drafts";
import { HAND } from "./hands";
import { pack, pastedIn, storedTags } from "./pack";
import {
  type Asked,
  type Draft,
  type FieldIssues,
  issuesToFields,
  type LinkProposal,
  NEW_REF,
  type Proposal,
  type Template,
  tieLinks,
  typedBeside,
  withoutBeside,
  withoutCopy,
  withSummary,
} from "./proposal";
import { hasPrivate } from "./quickDrafts";
import {
  asideOf,
  asRead,
  differs,
  heldWords,
  keyOf,
  note,
  notSaved,
  onlyPressed,
  type Session,
  sameText,
  savedWords,
  setAside,
  settle,
  touch,
  whyNot,
} from "./session";
import { type Batch, failed, landSaves, lands, noAnswer, post, remark, say, wayOf } from "./submitQueue";
import { settleLinks, tiesLeft, untie } from "./ties";
import { fileMade, submitBatch, WRITTEN } from "./useSubmit";
import { factProposals, factsLeft } from "./valueText";
import { within } from "./within";

type CheckIssue = components["schemas"]["CheckIssue"];
type Submitted = components["schemas"]["Submitted"];
/** What the service says of a written record. */
type Made = { record_id?: string; revision_id?: string; review_state?: string; same?: string };
/** Any record on the screen says enough: there is no other revision to wait for. */
const ANY = { revision: Number.POSITIVE_INFINITY };

/** How long a save waits for the text another wrote meanwhile; after it the text goes as it is. */
export const CATCH_UP_MS = 5000;
/** How long what the text needs of the service may take; after it the text waits as one nobody answered. */
const ASK_MS = 15_000;
/** When a text nobody answered goes again: after the first time, the second, and each later one. */
const PAUSES = [5_000, 30_000, 120_000];

/** A revision a text began from. */
export interface From {
  id: string;
  n: number;
  payload: Record<string, unknown>;
}
const fromOf = (v: components["schemas"]["RecordView"]): From => ({
  id: v.revision_id ?? "",
  n: v.revision,
  payload: v.payload as From["payload"],
});
/** What an editor or a page knows of its record already; the rest is asked of the service. */
export interface Known {
  start?: From;
  forms?: Template[];
  labels?: Record<string, string>;
  /** The names once the links of the record have answered. */
  waitLabels?: () => Promise<Record<string, string>>;
  /** The name of a crystal others see, for the toast of a press. */
  name?: string;
  /** What the toast says, when it is no plain save. */
  toast?: string;
  /** A new record: the text as «Отменить» leaves it, when it does not go on in its form. */
  former?: Draft;
  /** The text is joined with what others wrote: what the toast says, the text as it was before, and what else goes
   * back with it. */
  joined?: { toast: string; former: Draft; undone: () => void };
}

/** written: the service has it. silent: nobody answered, it goes again by itself. kept: it waits for the person. */
export type Fate = "written" | "silent" | "kept" | "undone" | "gone";

/** The page of a record, while it is on the screen: it tells itself what became of the text. That of a new one stands
 * under the key of its text. */
export interface Page {
  /** Another changed the same place, or the record moved on again: there is something to compare. */
  onApart?: (draft: Draft, issues: FieldIssues | null) => void;
}
const pages = new Map<string, Page>();
export function showPage(ref: string, page: Page) {
  pages.set(ref, page);
  return () => {
    if (pages.get(ref) === page) pages.delete(ref);
  };
}
export const onScreen = (ref: string) => pages.has(ref);

/** Opens a record, or the page of a new one by its key, from a line (Sessions.tsx, which has the router). */
let opens: ((ref: string) => void) | null = null;
export function openWith(open: (ref: string) => void) {
  opens = open;
  return () => {
    opens = null;
  };
}
export const leadTo = (ref: string) => {
  const open = opens;
  return open ? { word: i18n.t("session.open"), press: () => open(ref) } : undefined;
};

/** A text kept back by leaving for another page: the line of its own page is not seen there. One that goes on with
 * somebody in its room needs no word. why: one may not write there any more. */
export function tellHeld(key: string, why?: string | null) {
  const left = loadDraft(key);
  const ref = key.startsWith(NEW) ? key : refOf(key);
  const way = leadTo(ref);
  if (!way || left?.session?.state !== "held" || left.session.room?.others || pages.has(ref)) return;
  if (why) return failed(notSaved(nameOf(left), why), way);
  say(ref, heldWords(nameOf(left)), way.word, way.press);
}

/** The name of the crystal when others see it, "" when that is not known; null: it is one's own. */
export function othersSee(qc: QueryClient, crystal: string | null): string | null {
  const session = qc.getQueryData(q.session().queryKey);
  const list = qc.getQueryData(q.crystals().queryKey)?.crystals;
  if (!session || !list) return "";
  const home = list.find((c) => c.id === crystal);
  if (!session.role && !home?.remote && (home || !crystal)) return null;
  return home?.name ?? "";
}

/** Nothing reaches the server of that crystal now: the text is not called saved, and has no time to undo. The line of
 * its page says «Нет сети». ref: a stored record; one the server does not know yet is written on this computer. */
function cutOff(qc: QueryClient, crystal: string | null, ref?: string): boolean {
  if (qc.getQueryData(q.session().queryKey)?.role) return !navigator.onLine;
  const home = qc.getQueryData(q.crystals().queryKey)?.crystals.find((c) => c.id === crystal);
  if (!ref || !home || writeGate(home.remote).change !== "needs_server") return false;
  const its = qc.getQueryData(teamQ.records(home.id).queryKey)?.records.find((r) => r.ref === ref);
  return its?.state !== "unsent" && its?.state !== "rejected";
}

/** The crystal of a record, as far as this window knows: it may have been published since the letters were typed. */
const homeOf = (qc: QueryClient, ref: string, was: string | null) =>
  qc.getQueryData(q.record(ref).queryKey)?.crystal?.id ?? was;

/** The parts a merge takes from the draft alone (amemo/versions/merge.py, the rule own): a change another person made
 * there is not joined by itself. */
const unjoined = (payload: object): string => {
  const p = payload as Record<string, unknown> & { scope?: { visibility?: unknown } };
  return JSON.stringify([p.key, p.provenance, p.confidence, p.scope?.visibility]);
};

/** What a save goes out with after another may have written: the joined text and the revision it goes over. */
type CaughtUp = Partial<Pick<Proposal, "payload" | "base_revision">>;

/** A save over a revision another wrote meanwhile (spec «Правка по-старому рядом»): three texts are joined, and without
 * a disputed place the result goes out over exactly the revision it was joined with. A disputed place is compared by
 * the person (ask). Any doubt (no answer, the record moved again): the text goes as it is, and the check of its
 * revision decides, so nothing another person wrote is ever replaced. */
async function join(
  qc: QueryClient,
  ref: string,
  { payload, typed, start }: { payload: Record<string, unknown>; typed: Draft; start: From },
): Promise<{ go: CaughtUp } | { ask: Draft }> {
  // begun over another revision than the one its editor stood on: the person joins it
  if (typed.revision && typed.revision !== start.n) return { ask: typed };
  const now = await readRecord(qc, ref);
  if (now.revision === start.n) return { go: {} };
  const joined = data(
    await api.POST("/records/{ref}/versions/draft/preview", {
      params: { path: { ref } },
      body: { base_revision: start.id, payload },
    }),
  );
  if (joined.heads.other !== now.revision_id) return { go: {} };
  if (joined.places.length) return { ask: { ...typed, revision: joined.base?.n ?? start.n } };
  return unjoined(now.payload) === unjoined(start.payload)
    ? { go: { payload: joined.result.payload, base_revision: now.revision } }
    : { go: {} };
}

/** What is typed beside a text without what an answered packet of it has written. */
const besideLeft = (ref: string, text: Draft, sent: Batch, answer: Submitted): Partial<Draft> => {
  const facts = factsLeft(ref, text.facts, sent.proposals, answer.records as unknown as Made[]);
  const ties = tiesLeft(ref, text.ties, sent.links);
  return { facts: facts.length ? facts : undefined, ties: ties.length ? ties : undefined };
};

const stale = (qc: QueryClient) => {
  for (const k of WRITTEN) void qc.invalidateQueries({ queryKey: [k] });
};

/** What the text began from, the forms of its crystal and the names of what the record links to. */
async function ground(qc: QueryClient, ref: string, text: Draft, known: Known) {
  const ask = { retry: false, networkMode: "always" } as const;
  if (known.start && known.forms) {
    const late = known.waitLabels ? await known.waitLabels().catch(() => ({})) : {};
    return { start: known.start, forms: known.forms, labels: { ...known.labels, ...late } };
  }
  const at = text.revision
    ? await qc.fetchQuery({ ...q.recordAt(ref, text.revision), ...ask })
    : await readRecord(qc, ref);
  const [forms, links] = await Promise.all([
    qc.fetchQuery({ ...q.templates("atom", at.crystal?.id), ...ask }),
    qc.fetchQuery({ ...q.links(ref), ...ask }),
  ]);
  const names = [...links.map((l) => l.other), ...(at.about ?? [])].map((x) => [x.ref, x.label]);
  return { start: fromOf(at), forms, labels: Object.fromEntries(names) as Record<string, string> };
}

/** Another person signed in on this page of a server: the text waits for the one who typed it. */
const foreign = (qc: QueryClient, s: Session) => {
  const me = qc.getQueryData(q.session().queryKey);
  return !!me && authorOf(me) !== s.by;
};
/** The sign-in changed after the service said who this is: whose text it is told when it says so again. */
const unsure = (qc: QueryClient) =>
  (qc.getQueryState(q.session().queryKey)?.dataUpdatedAt ?? 0) < auth.since();

/** Nobody took the text, and nobody refused it: the service is away, the sign-in is lost, or the window is out of
 * date (api/renew.ts): nothing was written then. */
const mute = (e: unknown) =>
  noAnswer(e) || (e instanceof ApiError && (e.status === 401 || e.code === "session_old"));

/** What the records begun from the fields of a text came to. lines: the words for each field left without its record;
 * put: lays the written ones into another state of the same text; why: one was refused, and this text waits with it;
 * silent: nobody took one yet. */
interface Took {
  lines: string[];
  put?: (text: Draft) => Draft;
  why?: string;
  silent?: true;
}

/** The record begun from a field goes first: a text of it that has ended here is sent at once. */
export async function hurry(qc: QueryClient, one: string) {
  if (wayOf(one)) await landSaves(one);
  else if (loadDraft(one)?.session?.hand === HAND) await landText(qc, one, {}, true);
}

/** A text that ends takes the records begun from its fields with it: one that ended a second before, here or in another
 * window, is waited for. null: the text was taken up meanwhile. */
async function takeAsked(qc: QueryClient, key: string, there: () => boolean): Promise<Took | null> {
  const left = loadDraft(key);
  const was = left?.session;
  if (!left?.asked?.length || !was) return { lines: [] };
  const { by } = was;
  const all = await Promise.all(
    left.asked.map(async (a) => ({ a, came: await cameTo(a.key, by, () => hurry(qc, a.key)) })),
  );
  const now = loadDraft(key);
  const s = now?.session;
  if (!there() || !now || s?.state !== "ended" || !sameText(s, was) || foreign(qc, was)) return null;
  for (const { a, came } of all) if (came.is === "refused") return { lines: [], why: notMade(a, came.why) };
  if (all.some(({ came }) => came.is === "silent")) return { lines: [], silent: true };
  const made = all.flatMap(({ a, came }) => (came.is === "made" ? [{ ...a, ref: came.ref }] : []));
  const waits: Asked[] = all.flatMap(({ a, came }) => (came.is === "typed" ? [a] : []));
  // Undoing a joining gives back its original kind and fields, including those absent from the joined text.
  const put = (text: Draft) => {
    let next = text;
    const left = (text.asked ?? []).filter((a) => {
      const answer = all.find((x) => x.a.key === a.key)?.came;
      if (answer?.is === "made") next = withRef(next, a.at, answer.ref);
      return !answer || answer.is === "typed";
    });
    return withAsked(next, left);
  };
  // with a link more it is another text, and goes under another key: one key never has two contents
  const session = made.length ? { ...s, n: (s.n ?? 0) + 1 } : s;
  saveDraft(key, { ...put(now), session });
  for (const { key: one } of made) takeAway(one);
  return { lines: waits.map(noLink), put };
}

/** A new record is made of its text. The draft stays until its page has gone over to the record (NewRecord.tsx): a
 * tab that still stands on the empty form would offer to write it once more. */
function landNew(qc: QueryClient, key: string, known: Known, now: boolean): Promise<Fate> {
  const make = async (tell: (fate: Fate) => void, there: () => boolean) => {
    const end = (fate: Fate) => {
      tell(fate);
      return undefined;
    };
    const first = loadDraft(key);
    const s = first?.session;
    // what went out may be written already: nothing is added to it
    const asks = !!first?.asked?.length && s?.state === "ended" && !s.sent && !foreign(qc, s) && !unsure(qc);
    const took: Took | null = asks ? await takeAsked(qc, key, there) : { lines: [] };
    if (!took) return end("gone");
    const left = asks ? loadDraft(key) : first;
    const was = left?.session;
    if (!left || was?.state !== "ended" || foreign(qc, was)) return end("gone");
    const text: Draft = { ...left, label: nameOf(left) };
    const goes = now || cutOff(qc, was.crystal);
    /** The toast has room for one word of a field left without its record; the others are told beside it. */
    const word = goes || known.toast ? undefined : took.lines[0];
    const keep = (then: Partial<Session>) => {
      if (draftMark(key) !== null) note(key, was, then);
      else saveDraft(key, { ...left, session: { ...was, ...then } });
    };
    const taken = () => {
      const other = loadDraft(key)?.session;
      return (!!other && !sameText(other, was)) || foreign(qc, was) || unsure(qc);
    };
    const unanswered = (e?: unknown) => {
      const away = (e instanceof ApiError && e.code === "needs_connection") || undefined;
      keep({ silent: { times: (was.silent?.times ?? 0) + 1, at: Date.now(), away } });
      return end("silent");
    };
    const refused = (list: CheckIssue[], message: string, form?: Template) => {
      const issues = issuesToFields(list, form);
      if (!list.length) issues.other.push(message);
      const why = whyNot(list, message, text);
      keep({ state: "refused", why, issues, sent: undefined, silent: undefined });
      if (!pages.has(key)) failed(notSaved(text.label, why ?? message), leadTo(key));
      return end("kept");
    };
    const meta = {
      label: text.label,
      what: text.kind,
      kind: text.kind,
      about: [],
      folder: was.begun?.folder,
      record: key,
      key: keyOf(was),
      now: goes,
      toast: known.toast ?? word ?? savedWords(text.label, { seen: known.name, here: pages.has(key) }),
      taken,
      onDone: (answer: Submitted) => {
        // the last one: a deviation goes with the note it departs from
        const made = (answer.records as unknown as { ref?: string }[] | undefined)?.at(-1)?.ref;
        // the text it was begun from finds it before this one is over
        if (made && left.wanted) layDown(key, { ref: made, label: text.label, by: was.by });
        note(key, was, { state: "written", made, sent: undefined, silent: undefined });
        tell("written");
      },
      onUndo: () => {
        // the records it took are in no other place any more
        if (known.former) saveDraft(key, took.put ? took.put(known.former) : known.former);
        // the filled form again, wherever the person is by now
        else keep({ state: "typing", sent: undefined, silent: undefined });
        tell("undone");
        if (!pages.has(key)) opens?.(key);
      },
    };
    try {
      if (unsure(qc) || took.silent) return unanswered();
      if (took.why) return refused([], took.why);
      if (was.sent?.key === meta.key)
        return submitBatch(qc, null, was.sent.body, {
          ...meta,
          now: true,
          onIssues: (list, message, e) => (mute(e) ? unanswered(e) : refused(list, message)),
        });
      const crystal = was.crystal ?? undefined;
      const onSend = (batch: Batch) => keep({ sent: { key: meta.key, body: batch } });
      if (text.deviation) {
        const { was: from, about } = text.deviation;
        const packet = await within(deviationPacket(qc, text, i18n.language, was.crystal), ASK_MS, null);
        if (!there() || taken()) return end("gone");
        if (!packet) return unanswered();
        return submitBatch(
          qc,
          null,
          { ...packet, crystal: packet.crystal ?? crystal },
          {
            ...meta,
            what: i18n.t("teamwork.news.event.deviation").toLowerCase(),
            about: [about?.ref ?? from?.ref ?? ""].filter((ref) => ref.startsWith("atm:")),
            onSend,
            onIssues: (list, message, e) => (mute(e) ? unanswered(e) : refused(list, message)),
          },
        );
      }
      const forms = known.forms ?? (await qc.fetchQuery({ ...q.templates("atom", crystal), retry: false }));
      const beside: LinkProposal[] = was.begun?.related
        ? [{ src: NEW_REF, dst: was.begun.related, rel: "see_also" }]
        : [];
      const place = { forms, labels: known.labels ?? {}, stored: new Set<string>(), extraLinks: beside };
      const packed = await within(
        pack(qc, text, () => text, place),
        ASK_MS,
        null,
      );
      if (!there()) return end("gone");
      if (!packed) return unanswered();
      const { draft, form, proposal, sent } = packed;
      const body = {
        proposals: [proposal],
        links: sent,
        ...pastedIn(proposal.payload, draft),
        ...(crystal ? { crystal } : {}),
      };
      if (taken()) return end("gone");
      for (const line of word ? took.lines.slice(1) : took.lines) remark(line);
      return submitBatch(qc, null, body, {
        ...meta,
        ...packed.meta,
        folder: meta.folder,
        onSend,
        onIssues: (list, message, e) => (mute(e) ? unanswered(e) : refused(list, message, form)),
      });
    } catch (e) {
      if (!there()) return end("gone");
      return !(e instanceof ApiError) || mute(e) ? unanswered(e) : refused(e.issues, problemText(e));
    }
  };
  return new Promise((tell) => {
    lands(key, (there) => make(tell, there));
  });
}

/** Sends a text that has ended. Until its packet is ready the record is landing (submitQueue.lands). now: the time to
 * undo is over, or nobody pressed anything. */
export function landText(qc: QueryClient, key: string, known: Known = {}, now = false): Promise<Fate> {
  if (key.startsWith(NEW)) return landNew(qc, key, known, now);
  const ref = refOf(key);
  const id = idOf(key);
  const madeOf = (answer: Submitted) =>
    (answer.records as unknown as Made[]).find((x) => x.record_id?.endsWith(id));
  const make = async (tell: (fate: Fate) => void, there: () => boolean, asks: (on: boolean) => void) => {
    const end = (fate: Fate) => {
      tell(fate);
      return undefined;
    };
    let left = loadDraft(key);
    if (left?.session?.state !== "ended" || foreign(qc, left.session)) return end("gone");
    let text: Draft = left;
    let was: Session = left.session;
    /** What became of the text. One taken away meanwhile (the storage was cleared) lies here again: no record has it. */
    const keep = (then: Partial<Session>) => {
      if (draftMark(key) !== null) note(key, was, then);
      else saveDraft(key, { ...text, session: { ...was, ...then } });
    };
    /** It is typed in another window by now, or it is not certain that its person is still the one signed in. */
    const taken = () => {
      const other = loadDraft(key)?.session;
      return (!!other && !sameText(other, was)) || foreign(qc, was) || unsure(qc);
    };
    /** Typed while nobody else saw the record, and published since: nobody pressed for those who see it there. */
    const published = () => {
      const home = homeOf(qc, ref, was.crystal);
      if (othersSee(qc, was.crystal) !== null || othersSee(qc, home) === null) return false;
      keep({ state: "held", crystal: home, silent: undefined });
      return true;
    };
    const unanswered = (e?: unknown) => {
      const away = (e instanceof ApiError && e.code === "needs_connection") || undefined;
      keep({ silent: { times: (was.silent?.times ?? 0) + 1, at: Date.now(), away } });
      return end("silent");
    };
    const apart = (draft: Draft, issues: FieldIssues | null) => {
      keep({ state: "apart", sent: undefined, silent: undefined });
      const page = pages.get(ref);
      if (page?.onApart) page.onApart(draft, issues);
      else failed(notSaved(draft.label, i18n.t("session.moved")), leadTo(ref));
      return end("kept");
    };
    const refused = (list: CheckIssue[], message: string, form?: Template) => {
      const issues = issuesToFields(list, form);
      if (issues.stale) return apart(text, issues);
      if (!list.length) issues.other.push(message);
      const why = whyNot(list, message, text);
      keep({ state: "refused", why, issues, sent: undefined, silent: undefined });
      if (!pages.has(ref)) failed(notSaved(text.label, why ?? message), leadTo(ref));
      return end("kept");
    };
    const written = (answer: Submitted, over?: number, alone = false) => {
      const made = alone ? undefined : madeOf(answer);
      const cut = answer.warnings?.some((w) => w.code === "private_removed");
      const hid = cut || loadDraft(key)?.session?.hid;
      const gone = { sent: undefined, silent: undefined };
      note(key, was, { state: "written", written: made?.revision_id, over, hid, ...gone });
      tell("written");
      const links = typedBeside(text) ? settleLinks(qc, ref, text, alone) : undefined;
      // kept beside another's text («Ждёт решения»): the record will not have it, and says so by itself
      if (made?.review_state === "pending") return settle(key, ANY);
      // the text goes once the record that has it is here, not with the answer: the page shows no older one
      void Promise.all([readRecord(qc, ref), links]).then(
        ([saved]) => settle(key, made?.same || alone ? ANY : saved),
        () => undefined,
      );
    };

    try {
      if (unsure(qc)) return unanswered();
      // a packet goes again before the record is joined: where the record is now is asked first
      if (was.sent && othersSee(qc, was.crystal) === null) {
        const read = await within(readRecord(qc, ref), ASK_MS, null);
        if (!there() || taken()) return end("gone");
        if (!read) return unanswered();
      }
      if (published()) return end("kept");
      // the very same as before, to the letter: whether it was written then is not known. Links and values without a
      // text go the same way below
      const again = was.sent?.key === keyOf(was);
      if (was.sent && again && was.sent.body.proposals.some((x) => x.record_id === id)) {
        const { key: sentKey, body } = was.sent;
        const { label, kind } = text;
        return submitBatch(qc, null, body, {
          label,
          what: kind,
          kind,
          about: [],
          key: sentKey,
          now: true,
          onDone: (answer) => written(answer, body.proposals[0]?.base_revision),
          onIssues: (_, __, e) => {
            if (mute(e)) return unanswered(e);
            // it was not written then, and the record may be another by now: it is packed and joined anew
            keep({ sent: undefined, n: (was.n ?? 0) + 1 });
            void landText(qc, key, {}, true).then(tell);
          },
        });
      }
      let start = known.start;
      if (was.sent && !again) {
        // letters were typed after a packet nobody answered. It may be written: they go over it, and not beside it
        const { key: sentKey, body } = was.sent;
        asks(true);
        const answer = await post(body, sentKey).catch((e: unknown) => {
          if (mute(e)) throw e;
          return null; // it was not written: the whole text goes now
        });
        const made = answer && madeOf(answer);
        const its = !!made && made.review_state !== "pending";
        const saved = its ? await within(readRecord(qc, ref), ASK_MS, null) : null;
        const follows =
          !!saved?.revision_id &&
          saved.revision_id === made?.revision_id &&
          body.proposals[0]?.base_revision === text.revision;
        asks(false);
        if (its && !saved) return unanswered();
        // the links and values it wrote are not typed any more: they would be written twice
        const rest = answer ? besideLeft(ref, text, body, answer) : {};
        if (answer) {
          stale(qc);
          void fileMade(answer, body.proposals).then((moved) => moved && stale(qc));
        }
        if (saved && follows) {
          start = fromOf(saved);
          const base = { id: start.id, n: start.n };
          const next = { ...rest, revision: start.n, copied: undefined, joined: withoutCopy(text).joined };
          note(key, was, { sent: undefined, base }, next);
        } else note(key, was, { sent: undefined }, rest);
        left = loadDraft(key);
        if (!there() || !left?.session || !sameText(left.session, was)) return end("gone");
        text = left;
        was = left.session;
      }

      let lines: string[] = [];
      let former = known.joined?.former;
      // links and values that went out alone go again as they are
      if (text.asked?.length && !was.sent) {
        const took = await takeAsked(qc, key, there);
        left = loadDraft(key);
        if (!took || !left?.session) return end("gone");
        text = left;
        was = left.session;
        if (took.silent) return unanswered();
        if (took.why) return refused([], took.why);
        lines = took.lines;
        // the answers are taken away: the text of before the joining has the links too, should it come back
        if (former && took.put) former = took.put(former);
      }

      const found = await within(ground(qc, ref, text, { ...known, start }), ASK_MS, null);
      if (!there()) return end("gone");
      if (!found) return unanswered();
      const { forms, labels } = found;
      const base = found.start.payload;
      const formOf = (kind: string) => forms.find((x) => x.code === kind);
      const named = (to: string) => to in labels;
      // a field that waits on is no change of the record
      const said: Draft = { ...text, asked: undefined };
      if (!differs(said, base, formOf, named)) {
        dropDraft(key, draftMark(key));
        for (const line of lines) remark(line);
        return end("gone");
      }
      const name = known.name ?? (othersSee(qc, was.crystal) || undefined);
      const goesNow = now || cutOff(qc, homeOf(qc, ref, was.crystal), ref);
      const first = known.joined || goesNow ? undefined : lines[0];
      const toast = known.joined?.toast ?? savedWords(text.label, { seen: name, here: pages.has(ref) });
      const common = {
        key: keyOf(was),
        now: goesNow,
        toast: first ?? (was.voice ? i18n.t("voice.replaced", { defaultValue: toast }) : toast),
        taken,
      };
      const goes = (send: () => string) => {
        if (taken()) return end("gone");
        for (const line of first ? lines.slice(1) : lines) remark(line);
        return send();
      };
      /** «Отменить»: the text lies aside, and «Вернуть» sends it as before. Where others read, a typed text
       * stays on the page with «Отправить», a voice replacement goes aside. Of a joined text it is the
       * joining: the text of before waits for it again. */
      const undone = (send: () => void) => () => {
        const other = loadDraft(key)?.session;
        const its = !!other && sameText(other, was);
        const stays = its && !former && !was.voice && othersSee(qc, was.crystal) !== null;
        if (stays) keep({ state: "held", sent: undefined, silent: undefined });
        else if (its && former) {
          saveDraft(key, former);
          dropDraft(asideOf(key, was.id));
          known.joined?.undone();
        }
        const back = its && !former && !stays ? setAside(key, draftMark(key), "undone") : null;
        tell("undone");
        if (its && !back) remark(i18n.t("session.undone"));
        if (!back) return;
        say(ref, i18n.t("session.undone"), i18n.t("session.back"), () => {
          if (back()) send();
        });
      };
      const home = homeOf(qc, ref, was.crystal);
      const facts = factProposals(ref, text.facts, i18n.language);
      if (!differs(withoutBeside(said), base, formOf, named)) {
        // links and values of the thing make no version of the record
        const links = tieLinks(ref, text.ties);
        const body: Batch =
          was.sent?.body ?? withSummary({ proposals: facts, links, ...(home ? { crystal: home } : {}) });
        const send = (): string =>
          submitBatch(qc, null, body, {
            ...common,
            label: text.label,
            what: text.kind,
            kind: text.kind,
            about: [],
            record: id,
            run: async (keepalive) => {
              let rest: Partial<Draft> = {};
              if (body.links.length || body.proposals.length) {
                keep({ sent: { key: keyOf(was), body } });
                const answer = await post(body, keyOf(was), keepalive);
                await fileMade(answer, body.proposals);
                rest = besideLeft(ref, text, body, answer);
              }
              await untie(text, keepalive).catch((e: unknown) => {
                // all else is written: the next try only takes away
                note(key, was, { sent: undefined }, rest);
                stale(qc);
                throw e;
              });
            },
            onDone: (answer) => written(answer, found.start.n, true),
            onIssues: (_, message, e) =>
              mute(e) ? unanswered(e) : refused(e instanceof ApiError ? e.issues : [], message),
            onUndo: undone(send),
          });
        return goes(send);
      }
      const place = { forms, recordId: ref, base, stored: storedTags(base), labels };
      const packed = await within(
        pack(qc, text, () => text, place),
        ASK_MS,
        null,
      );
      if (!there()) return end("gone");
      if (!packed) return unanswered();
      const { draft, form, proposal, sent, meta } = packed;
      const asIs: { go: CaughtUp } = { go: {} };
      const joined = found.start.id
        ? await within(
            join(qc, ref, { payload: proposal.payload, typed: draft, start: found.start }).catch(() => asIs),
            CATCH_UP_MS,
            asIs,
          )
        : asIs;
      if (!there()) return end("gone");
      if (published()) return end("kept"); // the record was read just now
      if ("ask" in joined) return apart(joined.ask, null);
      const room = was.room ? { room: was.room.id } : {};
      const going: Proposal = { ...proposal, ...joined.go, ...room };
      // the joining took them out already, and the save has nothing left to warn of
      const hid = (joined.go.payload && hasPrivate(proposal.payload)) || undefined;
      const send = (): string =>
        submitBatch(
          qc,
          null,
          {
            proposals: [going, ...facts],
            ...(was.voice ? { reason: "voice" } : {}),
            links: sent,
            ...pastedIn(going.payload, draft),
            ...(facts.length && home ? { crystal: home } : {}),
          },
          {
            ...meta,
            ...common,
            onSend: (body) => keep({ sent: { key: keyOf(was), body }, hid }),
            onDone: (answer) => written(answer, going.base_revision),
            onIssues: (list, message, e) => (mute(e) ? unanswered(e) : refused(list, message, form)),
            onUndo: undone(send),
          },
        );
      return goes(send);
    } catch (e) {
      asks(false);
      if (!there()) return end("gone");
      return !(e instanceof ApiError) || mute(e) ? unanswered(e) : refused(e.issues, problemText(e));
    }
  };
  return new Promise((tell) => {
    lands(id, (there, asks) => make(tell, there, asks));
  });
}

/** A text ends that has no editor: by the button of its line (press), or because nobody types it any more (leave):
 * then one that others would see stays here and waits for a press, and one that waited for it stays as it is. */
export async function endText(
  qc: QueryClient,
  key: string,
  how: "press" | "leave",
  known: Known = {},
  now = false,
): Promise<Fate> {
  const left = loadDraft(key);
  if (!left || left.session?.state === "shared" || left.session?.state === "written") return "gone";
  if (how === "leave" && onlyPressed(left)) return "kept";
  const me = qc.getQueryData(q.session().queryKey);
  // a text of 0.1.0a19 has no session: the press begins one
  const of = { by: me ? authorOf(me) : "", crystal: null, base: null };
  const was = left.session ?? touch(undefined, of);
  if (foreign(qc, was)) return "gone";
  let text = asRead(left);
  // a new record has a page by its key, and is where it was begun
  const fresh = key.startsWith(NEW);
  const ref = fresh ? key : refOf(key);
  if (!text) {
    const why = i18n.t("session.why.unread");
    saveDraft(key, { ...left, session: { ...was, state: "refused", why, hand: HAND } });
    if (!pages.has(ref)) failed(notSaved(left.label, why), leadTo(ref));
    return "kept";
  }
  if (text.kind !== left.kind && left.asked?.length) {
    const mark = draftMark(key);
    const forms =
      known.forms ??
      (await qc.ensureQueryData({ ...q.templates("atom", was.crystal), retry: false }).catch(() => null));
    if (draftMark(key) !== mark || foreign(qc, was)) return "gone";
    if (!forms) {
      failed(notSaved(left.label, i18n.t("region.offline")), leadTo(ref));
      return "kept";
    }
    text = sourceFields(left, text, forms, remark);
  }
  if (fresh && !hasText(text)) {
    dropDraft(key);
    return "gone";
  }
  // one that had ended was pressed, or is one's own: it only did not get there
  const home = fresh ? was.crystal : homeOf(qc, ref, was.crystal);
  const held = how === "leave" && was.state !== "ended" && othersSee(qc, home) !== null;
  const ended = { source: undefined, why: undefined, issues: undefined, hand: HAND } as const;
  // a press is for the crystal the record is in now
  const crystal = held || how === "press" ? home : was.crystal;
  saveDraft(key, { ...text, session: { ...was, ...ended, crystal, state: held ? "held" : "ended" } });
  return held ? "kept" : landText(qc, key, known, now);
}

/** The texts of this window nobody answered, and when each is to go again. One on its way is not among them. */
const waiting = (by: string) =>
  [...keysOf(EDIT), ...keysOf(NEW)].flatMap((key) => {
    const s = loadDraft(key)?.session;
    if (s?.state !== "ended" || !s.silent || s.hand !== HAND || s.by !== by) return [];
    if (wayOf(idOf(key))) return [];
    const { times, at } = s.silent;
    return [{ key, at: at + (PAUSES[Math.min(times, PAUSES.length) - 1] ?? 0) }];
  });

/** When the next of them is to go again; null: none waits. */
export function nextTry(by: string): number | null {
  const due = waiting(by).map((x) => x.at);
  return due.length ? Math.min(...due) : null;
}

/** They go again: those whose pause is over, or all of them, when something says that there may be an answer now. */
export function tryAgain(qc: QueryClient, by: string, all = false) {
  for (const { key, at } of waiting(by)) if (all || at <= Date.now()) void landText(qc, key, {}, true);
}
