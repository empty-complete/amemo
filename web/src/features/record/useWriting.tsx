// Writing over a record (its page keeps only the pencil and the place): when the editor opens and over which text, what
// is typed and not stored yet, a shared text, a save of another meanwhile, and the end of the session. A text begun over
// an older revision goes on over that one; it is joined with what was written since at its end, or by «Объединить…».
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { refreshTeam } from "../../api/queries/team";
import type { components } from "../../api/schema";
import { shortcuts } from "../../app/shortcuts";
import { usePagePlace } from "../../app/tabs/memory";
import { type Lang, type LangLike, langOf, slotOf } from "../../ui/lang";
import { oneText } from "../../ui/textOf";
import { useOnline } from "../../ui/useOnline";
import type { Ended } from "../live/collab";
import type { OwnTextNow } from "../live/fields";
import { useEditedBy } from "../live/said";
import { useEditingMark, useLive } from "../live/stream";
import { SHOWN, useTogether } from "../live/Together";
import type { Settle } from "../versions/kept";
import type { JoinAim } from "../versions/useJoin";
import { readRecord } from "../write/afterOwnSaves";
import { missingFields } from "../write/asked";
import {
  authorOf,
  draftKey,
  draftMark,
  draftText,
  dropDraft,
  editKeyOf,
  holdSignIn,
  inWindow,
  loadDraft,
  saveDraft,
  saveTextFile,
} from "../write/drafts";
import { endText, type From, landText, type Page, showPage } from "../write/land";
import {
  askedForKind,
  type Draft,
  draftTexts,
  type FieldIssues,
  fromPayload,
  toProposal,
  typedSlots,
  upgraded,
  withoutCopy,
} from "../write/proposal";
import { hasPrivate } from "../write/quickDrafts";
import { type Ending, type NotWritten, RecordEditor, type RecordEditorProps } from "../write/RecordEditor";
import type { Parts } from "../write/RecordForm";
import { rest, rested, rouse, wake } from "../write/rest";
import { asideOf, asRead, type Lost, setAside, takeUp, touch, typedOver } from "../write/session";
import { failed, hush, landing, landSaves, packetOf, remark, say, takeBack } from "../write/submitQueue";
import { within } from "../write/within";
import { takeCorrection, takeOwn } from "./arrival";
import { copyText } from "./copyText";
import { recordPath } from "./ref";
import type { Rights } from "./rights";
import { useTextSaid } from "./SessionLine";
import type { Said } from "./StateLine";
import type { Writing } from "./Ties";
import { taken, wholeOf } from "./takeHome";
import { useTurn } from "./turn";
import { dropSaid, sourceView, useOverlay, useTyped } from "./typed";
import { useKept } from "./useKept";
import { useOwnVersion } from "./useOwnVersion";
import { type Stood, stoodOf, useWritingSaid } from "./useWritingSaid";

type View = components["schemas"]["RecordView"];
type Payload = Record<string, unknown>;
type Worded = { body?: LangLike | null };
/** «Объединить…» of the typed text. base: the revision it was begun over; text and mark: what is joined, and that it is
 * still the one typed. */
type Joined = { base: { id: string; n: number }; payload: Payload; text: Draft; mark: string };

/** The reasons of an ended shared text that say one may not write there any more. */
const lostOf = (why: Ended | null): Lost | null =>
  why === "closed" || why === "read_only" || why === "record_closed" ? why : null;

/** How long the pencil waits for the answer to one's own save and for the record read after it. */
export const OPEN_MS = 20_000;

export function useWriting(
  saved: View,
  rights: Rights,
  lang: string,
  /** Two versions are joined in the place of the page (versions/Desk.tsx). */
  away: boolean,
  /** The service has the record no more for this person: what stands here was read before. */
  gone: Lost | null = null,
) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const uuid = saved.ref.replace(/^(atm|ent):/, "");
  const session = useQuery(q.session());
  const navigate = useNavigate();
  const online = useOnline();
  const { team, person, shut, writer, serverPage } = rights;
  // «Своя версия» leads here with the editor open, «Объединить…» of the versions with the joining
  const [arrival] = useState(() => takeOwn(saved.ref));
  const [correction, setCorrection] = useState(() => takeCorrection(saved.ref));
  const came = useRef(arrival === "join" ? null : arrival);
  const place = usePagePlace().__TSR_key;
  // the tab was behind another one with its editor open (write/rest.ts)
  const [editing, changeEditing] = useState(() => !!came.current || rested(place));
  const templates = useQuery({ ...q.templates("atom", saved.crystal?.id), enabled: person });
  // the revision the text in the editor began from, with its payload (read-6 live-moved-0, 2): set when the editor
  // opens; «Писать вместе», its kept draft and a save alone count from it, never from a newer revision read meanwhile
  // slot — the language of the text in the editor, the same until it closes, whatever the screen speaks meanwhile
  // text — it began with one left in the room of a shared text (Session.room)
  // old — the record was another by then: it is no beginning of a shared text
  type Start = From & { slot: string; text?: string; old?: boolean };
  const [from, setFrom] = useState<Start | null>(null);
  const [joining, setJoining] = useState<Joined | null>(null);
  /** The number of the revision a text here was begun over, when the record is another by now. */
  const olderThan = (now: number) => {
    const left = session.data && loadDraft(editKeyOf(saved.ref, authorOf(session.data) || null));
    return left?.revision && left.revision !== now ? left.revision : null;
  };
  const readAt = (n: number) => qc.fetchQuery(q.recordAt(saved.ref, n));
  // what was typed is what one reads, from the first letter until the record has it: an old text without a word looked
  // as if nothing was saved. The open editor holds its text itself, and is counted from the stored one. One over an
  // older revision waits until that is here
  const writing = editing && !!templates.data && (!!from || !olderThan(saved.revision));
  // the shared text is over for this person, and goes on as an ordinary one: why
  const [alone, setAlone] = useState<Ended | null>(null);
  const [notWritten, setNotWritten] = useState<NotWritten | null>(null);
  const waiting = useTyped(saved, writing, { told: gone ?? lostOf(alone), over: from?.n });
  const editKey = waiting.key ?? draftKey("edit", saved.ref);
  const turn = useTurn(`${place}/${editKey}`, editKey, writing, changeEditing, person, !!joining || away);
  const { setEditing } = turn;
  const newer = useOverlay(saved, waiting);
  const over = writing ? null : newer;
  const view = over ?? saved;
  const links = useQuery(q.links(view.ref));
  const knownLabels = (l: typeof links.data): Record<string, string> =>
    Object.fromEntries([
      ...(l ?? []).map((x) => [x.other.ref, x.other.label]),
      ...(view.about ?? []).map((a) => [a.ref, a.label]),
    ]);
  const waitLabels = async () => knownLabels(await qc.ensureQueryData(q.links(view.ref)));
  /** The text «Сохранить у себя» made an own record of. */
  const whole = useRef<Draft | null>(null);
  const own = useOwnVersion(view, () => {
    // everything typed here is in the own record: neither copy of it is offered again, nor sent by leaving
    ending.current?.("taken");
    together.dropCopy();
    closeEditor();
    return taken(editKey, whole.current);
  });
  // the version of a connected cloud crystal: who edits it now is asked only there
  const other = view.versions?.other;
  const elsewhere = other && !other.mine && other.connection !== "disconnected" ? other : null;
  const tpl = templates.data?.find((x) => x.code === rights.kind);
  // a draft may have another kind than the stored text: its fields are those of its own form
  const formOf = (code: string) => templates.data?.find((x) => x.code === code) ?? tpl;
  /** The draft of this browser. One begun in 0.1.0a19 gets the words that stood outside its text field then; began is
   * the revision it lies over. */
  const typedDraft = (began: { revision: number; payload: unknown } = saved) => {
    const left = loadDraft(editKey);
    const at = from ? { revision: from.n, payload: from.payload } : began;
    return left?.revision === at.revision ? upgraded(left, at.payload as never) : left;
  };
  const draft = editing ? typedDraft() : null;
  // who edits («Сейчас»): a cloud record kept in full on the own amemo, or any record on the server page; the pencil
  // tells the others the id of the record, never its text
  const liveCrystal = (serverPage ? !session.data?.off?.includes("live") : !!team.remote?.sync)
    ? view.crystal?.id
    : undefined;
  useEditingMark(liveCrystal, view.ref, editing && person);
  /** Who types here, and over what: it lies with the text (Draft.session). */
  const typist = (start: { id: string; n: number } | null = from) => ({
    by: session.data ? authorOf(session.data) : "",
    crystal: saved.crystal?.id ?? null,
    base: start && { id: start.id, n: start.n },
  });
  const slotIn = (payload: View["payload"]) => slotOf(oneText(payload as Worded).body, lang) ?? langOf(lang);
  const revisionOf = (v: View): From => ({
    id: v.revision_id ?? "",
    n: v.revision,
    payload: v.payload as Payload,
  });
  const fromOf = ({ id, n, payload }: From): Start => {
    const left = typedDraft({ revision: n, payload });
    const its = left?.session?.room && left.session.state !== "shared";
    return {
      id,
      n,
      payload,
      slot: left?.slots?.body ?? slotIn(payload as View["payload"]),
      ...(its ? { text: left.body } : {}),
    };
  };
  const startAt = from?.n ?? view.revision;
  // «Исправить»: what the service did not take, at its fields
  const [faults, setFaults] = useState<FieldIssues | null>(null);
  const [editorGen, setEditorGen] = useState(0);
  const starts = useRef(0);
  /** The editor begins on the revision its text was begun over, or on the one of now. */
  const startOver = () => {
    starts.current += 1;
    const mine = starts.current;
    const old = olderThan(saved.revision);
    if (!old) return setFrom(fromOf(revisionOf(saved)));
    // a text that goes on without its room: its editor knows that revision
    if (from?.n === old) return setFrom({ ...fromOf(from), old: true });
    setFrom(null);
    readAt(old).then(
      (was) => starts.current === mine && setFrom({ ...fromOf(revisionOf(was)), old: true }),
      () => {
        if (starts.current !== mine) return;
        const typed = loadDraft(editKey);
        if (typed && old > saved.revision) {
          // the record is not read anew yet: over the revision before, what another has written since says the same on
          // both sides of the joining
          saveDraft(editKey, { ...typed, revision: saved.revision });
          return setFrom(fromOf(revisionOf(saved)));
        }
        failed(t("region.offline"));
        setEditing(false);
      },
    );
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the revision when the editor opened, not every later one
  useEffect(() => {
    setFaults(draft?.session?.issues ?? null);
    if (!editing) {
      setFrom(null);
      setNotWritten(null);
      setCorrection(null);
      // the crystal may not say yet that one may write there no more
      setAlone(lostOf);
      came.current = null;
      return;
    }
    // it is typed here from now on, wherever it was before
    takeUp(editKey);
    rouse(editKey);
    startOver();
    return () => {
      starts.current += 1;
    };
  }, [editing]);
  // The editor opens on what is written: one's own save that is on its way goes first, and the record is read again. So
  // a second edit is never begun beside the first one, where it would be joined with it as with another person's text
  // (read-20 live-0, read-21 live-0 … live-3, 5). Within its time to undo the text is taken back: it is one edit still
  const [opening, setOpening] = useState<{ n: number | null } | null>(null);
  const pressed = useRef(0);
  const closeEditor = () => {
    pressed.current += 1;
    setOpening(null);
    setEditing(false);
  };
  // the end of the text in the open editor: the editor puts it here (RecordEditor)
  const ending = useRef<((how: Ending) => boolean) | null>(null);
  const stays = useRef(false);
  const rests = useRef(false);
  // the tab of this page goes behind another one: the text rests, and the editor opens on it again
  const tab = useRef<{ rest: () => boolean; wake: () => void }>({ rest: () => false, wake: () => {} });
  tab.current = {
    rest: () => editing && !together.showing && rest(place, editKey),
    wake: () => wake(place),
  };
  useEffect(() => {
    rests.current = false;
    tab.current.wake();
    return () => {
      rests.current = tab.current.rest();
    };
  }, []);
  const readNow = () => readRecord(qc, view.ref);
  /** What the record says by now is no text of its own any more. */
  const drop = (now: View) => dropSaid(qc, editKey, now, templates.data);
  /** The text goes on where it was sent from: nothing has gone out. One joined with what another wrote is not it. */
  const back = () => {
    const joined = packetOf(uuid)?.base_revision;
    return (!joined || joined === loadDraft(editKey)?.revision) && takeBack(uuid);
  };
  const openEditor = async () => {
    hush(saved.ref);
    pressed.current += 1;
    const mine = pressed.current;
    if (back()) {
      takeUp(editKey);
      return setEditing(true);
    }
    // a save already answered counts until the record is read again: the screen still shows the text before it
    if (!landing(uuid) && !qc.getQueryState(q.record(view.ref).queryKey)?.isInvalidated) {
      if (olderThan(saved.revision)) {
        setOpening({ n: null });
        await drop(saved);
        if (pressed.current !== mine) return;
        setOpening(null);
      }
      return setEditing(true);
    }
    setOpening({ n: null });
    const land = async () => {
      const { kept } = await landSaves(uuid);
      if (pressed.current !== mine) return null;
      // nobody answered: the text is here still, and there is nothing newer to read
      if (loadDraft(editKey)?.session?.silent) return { kept, now: saved };
      const now = await readNow().catch(() => null);
      if (now) await drop(now);
      return { kept, now };
    };
    const found = await within(land(), OPEN_MS, "late" as const);
    if (pressed.current !== mine || !found) return;
    if (found === "late" || !found.now) {
      setOpening(null);
      failed(t(found === "late" ? "record.no_answer" : "region.offline"));
      return;
    }
    // kept beside another's text («Ждёт решения»): the page says so, and the next press opens the editor
    setOpening(found.kept ? null : { n: found.now.revision });
  };
  useEffect(() => {
    // the page shows the answer a moment after it came
    if (opening?.n == null || saved.revision < opening.n) return;
    setOpening(null);
    setEditing(true);
  }, [opening, saved.revision, setEditing]);
  /** A text left in the room of a shared one goes back into it. Over a record of a later revision it goes on alone. */
  const write = () => {
    setAlone(null);
    const { unsaved, goOn, drop: forget } = together;
    const left = unsaved && loadDraft(editKey);
    const moved = left?.session?.room && left.revision !== saved.revision;
    if (unsaved && goOn && !moved) return goOn();
    if (left?.session?.room) forget();
    void openEditor();
  };
  const saveWaits = useRef<(() => boolean) | null>(null);
  const toggle = useRef(() => {});
  toggle.current = () => {
    if (joining) return;
    if (!editing && !opening) write();
    // what is typed becomes the text of the record; while the save of a shared text waits for its answer, nothing new
    // is begun beside it
    else if (!ending.current?.("press") && !saveWaits.current?.()) closeEditor();
  };
  // «Писать вместе»: in the open editor of a person, on a server that offers it; the first text goes out on it. In
  // reading: a shared text left on this computer, and «Писать вместе» as the pencil and the question in one press
  const bodySlot = from?.slot ?? slotIn(saved.payload);
  const together = useTogether({
    crystal: liveCrystal,
    record: view.ref,
    base: from?.id ? from : null,
    slot: bodySlot,
    began: from?.text,
    open: editing && !!from?.id,
    enabled: editing && person && !waiting.lost && !!from?.id,
    // a text over an older revision is joined with what was written since first (together-send-1)
    fresh: !from?.old && (loadDraft(editKey)?.revision ?? startAt) === startAt,
    draft: () => {
      const typed = typedDraft();
      const payload = oneText((from?.payload ?? saved.payload) as Record<string, unknown>);
      if (!typed) return payload;
      const body = draftTexts(withoutCopy(typed), payload, bodySlot as Lang);
      return { ...payload, kind: typed.kind, body };
    },
    // the typed text is in the shared one: a draft that says nothing more than the record goes, or the next opening
    // of the editor would ask to merge it
    keepBody: (body) => {
      const left = typedDraft();
      if (!left) return;
      const opened = {
        ...fromPayload((from?.payload ?? saved.payload) as never, tpl, view.target),
        revision: from?.n ?? view.revision,
      };
      const next = { ...withoutCopy(left), body, session: undefined };
      if (JSON.stringify(next) === JSON.stringify(opened)) dropDraft(editKey);
      else saveDraft(editKey, { ...next, session: touch(left.session, typist(), "shared") });
    },
    service: !serverPage,
    reading:
      !editing && session.data?.agent.startsWith("person:")
        ? (saved.payload as Record<string, unknown>)
        : undefined,
    onOpen: person && !shut ? () => void openEditor() : undefined,
  });
  useKept({
    together,
    key: editKey,
    target: saved.target,
    formOf: templates.data ? formOf : null,
    editing,
    mark: waiting.mark,
    typist,
    reopen: () => {
      ending.current?.("taken"); // nothing was typed in the editor that goes
      startOver();
      setEditorGen((g) => g + 1);
    },
  });
  stays.current = editing && !writing;
  // the text of this page, sent from here or from its line, has to be joined (write/land.ts): the line says so
  const apart = useRef<Page["onApart"]>(() => {});
  apart.current = (_, issues) => {
    if (issues?.stale) void qc.invalidateQueries({ queryKey: q.record(saved.ref).queryKey });
  };
  useEffect(() => showPage(saved.ref, { onApart: (typed, why) => apart.current?.(typed, why) }), [saved.ref]);
  // a lost sign-in does not cover a text that waits here (SignIn)
  const waitsHere = useRef(false);
  waitsHere.current = !!waiting.draft && !["written", "shared"].includes(waiting.draft.session?.state ?? "");
  useEffect(() => holdSignIn(() => waitsHere.current), []);
  const ownText: OwnTextNow = async () => {
    const typed = loadDraft(editKey);
    // what it was typed over: the fields its form does not show are those of then
    const at = typed?.revision ?? from?.n ?? saved.revision;
    const known = [revisionOf(saved), from].find((x) => x?.n === at);
    const read = known ?? (await readAt(at).then(revisionOf, (e) => (gone ? null : Promise.reject(e))));
    // the service has no text of a record that is gone: the fields its form does not show are those read last
    const was = read ?? { ...revisionOf(saved), id: "" };
    const base = was.payload;
    whole.current = typed && (await wholeOf(qc, typed, templates.data, base));
    const payload = whole.current ? typedOver(whole.current, base, formOf) : base;
    return { payload, base: was.id || null };
  };
  /** «Объединить…»: what is typed and what was saved since are laid along the revision both began from. */
  const openJoin = async () => {
    const left = loadDraft(editKey);
    const typed = left && asRead(left);
    // an «Исходник» that cannot be read is mended first
    if (!typed) return void openEditor();
    pressed.current += 1;
    const mine = pressed.current;
    setOpening({ n: null });
    try {
      const now = await readNow();
      const was = typed.revision && typed.revision !== now.revision ? await readAt(typed.revision) : now;
      await drop(now);
      if (pressed.current !== mine) return;
      const mark = draftMark(editKey);
      if (!mark || !was.revision_id) return;
      // nobody wrote since: it goes as it is
      if (was === now) return void endText(qc, editKey, "press", { name: waiting.name });
      const base = was.payload as Payload;
      const text = upgraded(typed, base as never);
      const sent = toProposal(text, formOf(text.kind), { recordId: saved.ref, base });
      turn.leave();
      const over = { id: was.revision_id, n: was.revision };
      setJoining({ base: over, payload: sent.proposal.payload, text, mark });
    } catch {
      if (pressed.current === mine) failed(t("region.offline"));
    } finally {
      if (pressed.current === mine) setOpening(null);
    }
  };
  /** The joined text goes over exactly the revision it was joined with; false: the record is another again. «Отменить»
   * takes back the joining, not the text. */
  const saveJoined = async (payload: Payload, current: string, settle: Settle) => {
    if (!joining) return true;
    const now = await readNow();
    if (now.revision_id !== current) return false;
    const { text, mark } = joining;
    if (draftMark(editKey) !== mark) {
      // it was typed on in another window: that text is not replaced
      failed(t("session.moved"));
      return true;
    }
    // «Черновики» knows by its base that the choices are those of this very text
    const its = touch(text.session, typist(joining.base), "apart");
    // A draft left in the source still names its waiting fields by the form it was opened with.
    const before = loadDraft(editKey) ?? text;
    const former: Draft =
      before.kind !== text.kind && before.asked?.length
        ? { ...before, session: { ...its, source: before.session?.source } }
        : { ...text, session: its };
    const kind = String(payload.kind ?? payload.entity_class ?? text.kind);
    const joined: Draft = {
      ...fromPayload(
        payload as never,
        formOf(kind),
        now.target,
        undefined,
        typedSlots(text),
        now.payload as never,
      ),
      // the records picked for [[Name]] stay picked, and what was typed beside the text goes with it
      wiki: text.wiki,
      links: text.links,
      ties: text.ties,
      untied: text.untied,
      facts: text.facts,
      asked: askedForKind(before, formOf(before.kind), formOf(kind)),
      pasted: text.pasted,
      revision: now.revision,
      // it goes over the text of now: no other one stands in its place any more
      session: { ...touch(its, typist(revisionOf(now))), replaced: undefined },
    };
    missingFields(text, joined, remark);
    saveDraft(editKey, joined);
    // what stands in <private>…</private> is not in the joined text: the typed one keeps it, aside
    if (hasPrivate(joining.payload))
      saveDraft(asideOf(editKey, its.id), { ...former, kept: { as: "private", at: Date.now() } });
    settle(true);
    const undone = () => settle(false);
    void endText(qc, editKey, "press", { joined: { toast: t("versions.done.merge"), former, undone } });
    return true;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the page opens for it
  useEffect(() => {
    if (arrival === "join" && templates.data) void openJoin();
  }, [!!templates.data]);
  const byKey = turn.keyboard;
  useEffect(() => {
    if (!person) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.code === shortcuts.edit.code) {
        e.preventDefault();
        // an open editor closes also when the record cannot be changed any more
        if (!shut && !editing) byKey();
        if (!shut || editing) toggle.current();
      }
    };
    // захват: Ctrl+E переключает чтение и правку и тогда, когда фокус в тексте редактора
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [person, shut, editing, byKey]);
  const left = waiting.draft?.session;
  /** Somebody stayed in the room of the shared text and is there still: it goes on with them, and needs no word. */
  const goesOn = left?.state === "held" && !!left.room?.others && together.others && !waiting.lost;

  // the text goes on without its room, in the ordinary editor and to its last letter (RecordEditor)
  const titleAt = useRef<number | null>(null);
  const goAlone = (why: Ended, caret: "text" | number | null) => {
    ending.current?.("taken");
    // a browser that is full holds the text in this window alone: then its copy stays
    if (inWindow(editKey)) together.leave();
    else together.dropCopy();
    came.current = null;
    turn.leave();
    if (caret === "text") turn.keyboard();
    else titleAt.current = caret;
    // the crystal says it a little later than the room did
    if (lostOf(why)) refreshTeam(qc);
    setAlone(why);
    startOver();
    setEditorGen((g) => g + 1);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the editor of the text is another one
  useLayoutEffect(() => {
    const at = titleAt.current;
    const title = turn.ref.current?.querySelector<HTMLTextAreaElement>(".title--edit");
    if (at === null || !title) return;
    titleAt.current = null;
    title.focus({ preventScroll: true });
    title.setSelectionRange(at, at);
  }, [editorGen, writing]);
  // the right to write is back (another sign-in, the role given again): what the room said of it is over
  const hellos = useLive(liveCrystal)?.hellos ?? 0;
  const may = person && !shut;
  const right = useRef({ hellos, may });
  useEffect(() => {
    const was = right.current;
    right.current = { hellos, may };
    const back = may && !was.may;
    if (!back && hellos === was.hellos) return;
    setAlone((why) => (why === "closed" || (back && why === "read_only") ? "not_together" : why));
  }, [hellos, may]);

  // what the grey line says (FINAL 21): in reading the state of the typed text with its press, in writing also those
  // who write there too. The words that stood when the editor opened stand on in it
  const { waits } = waiting;
  const said = useTextSaid(waiting, { onOpen: write, onJoin: () => void openJoin(), atTitle: true });
  const stood = useRef<Stood | null>(null);
  if (!editing) stood.current = stoodOf(waits, waiting.draft);
  // a kind without a text has nothing to write together
  const shares = SHOWN && tpl?.body !== "none";
  const who = useEditedBy(liveCrystal, view.ref, editing);
  const pairs = elsewhere && !team.remote ? elsewhere : null;
  const there = useEditedBy(pairs?.crystal.id, pairs?.ref ?? "", false, pairs?.crystal.name);
  const inWriting = useWritingSaid({
    typed: waiting,
    together: shares ? together : { ...together, question: null, ask: null },
    alone,
    notWritten,
    stood: stood.current,
    moved: !!from?.old && saved.revision > from.n,
    offline: team.change === "needs_server" || (serverPage && !online),
    who,
  });
  const inReading = goesOn || !said ? null : { ...said, presses: editing ? undefined : said.presses };
  const join = shares && !editing ? (together.join ?? (together.unsaved ? together.goOn : null)) : null;
  const press = (word: string, run: (() => void) | null) => (run ? [{ word: t(word), run }] : undefined);
  /** «Анна правит», in reading: beside who wrote the text. */
  const live: Said | null = who
    ? { words: who, presses: press("live.together", join) }
    : there && pairs
      ? { words: there, presses: press("live.open", () => void navigate(recordPath(pairs.ref))) }
      : null;

  // the deeds of a text that may not be written here any more (FINAL 21)
  const lost = writing || waits === "closed" ? waiting.lost : null;
  const textNow = () =>
    draftText(draftMark(editKey) ?? JSON.stringify(fromPayload(saved.payload as never, tpl, saved.target)));
  const discard = () => {
    if (editing) {
      ending.current?.("taken");
      together.dropCopy();
      closeEditor();
    }
    const back = setAside(editKey, draftMark(editKey), "removed");
    if (back) say(saved.ref, t("session.removed"), t("session.back"), back);
  };

  /** The text in writing. under: the grey line, which keeps its place under the title. */
  const editor = (
    under: ReactNode,
    onSelection: RecordEditorProps["onBodySelection"],
    onSource: (source: View["sources"][number]) => void,
    parts: (typed: Writing) => Parts,
    voice?: RecordEditorProps["voice"],
  ) => (
    <RecordEditor
      under={under}
      voice={voice}
      crystal={view.crystal?.id}
      // not the revision: a save of another meanwhile does not close the editor («Сейчас»)
      key={`${view.ref}-${editorGen}`}
      sourcesChanged={!draft && correction?.revision === saved.revision}
      initial={
        draft ?? {
          ...fromPayload(
            correction?.revision === saved.revision
              ? { ...(saved.payload as Payload), sources: correction.sources }
              : (saved.payload as Payload),
            tpl,
            saved.target,
          ),
          revision: saved.revision,
        }
      }
      // «About» and the linked records: a [[label]] of a later edit keeps the record it links to now
      labels={knownLabels(links.data)}
      // the links may answer after the editor opened (an edit address, a restored draft): saving waits
      waitLabels={waitLabels}
      onBodySelection={onSelection}
      parts={(typed, change) => parts({ draft: typed, change })}
      sourceView={(typed) => sourceView(typed, saved.sources)}
      onSource={onSource}
      recordId={view.ref}
      // the fields the form does not show come from the revision the text began from, as its tags do
      base={(from?.payload ?? saved.payload) as never}
      draftKey={editKey}
      session={{
        of: typist(),
        start: from ?? undefined,
        first: came.current ?? undefined,
        seen: waiting.seen,
        name: waiting.name,
        end: ending,
        stays,
        rests,
      }}
      // a crystal whose access is over has no channel any more: a shared text that is open still ends in the editor
      together={SHOWN && (liveCrystal || together.shared) ? together : undefined}
      onAlone={goAlone}
      onNotWritten={setNotWritten}
      lost={waiting.lost}
      taking={own.busy}
      waits={saveWaits}
      issues={faults}
      onQueued={closeEditor}
      onCancel={closeEditor}
    />
  );

  return {
    /** The page itself, which stays in its place between reading and writing (turn.ts). */
    page: turn.ref,
    /** The page gives its place to another screen for a while, and comes back where it stood. */
    stepAside: turn.leave,
    /** What the page shows: the stored record, or the text typed over it that is not stored yet. */
    view,
    /** The typed text stands on the page. */
    over: !!over,
    links: links.data,
    editing,
    /** The forms have come: the editor stands in the place of the text. */
    writing,
    /** The text of this one record is typed: «Готово». */
    finishing: writing,
    opening: !!opening || (editing && !writing),
    /** The pencil and «Готово». */
    toggle: () => toggle.current(),
    /** A step into the history: what is typed ends as by every other way out. */
    leave: () => {
      if (!ending.current?.("leave")) closeEditor();
    },
    openEditor: write,
    waiting,
    editKey,
    tpl,
    sharedUndo: together.showing ? together.shared?.undo : undefined,
    /** Access ended before the editor arrived, or while it was shared. Without the form we cannot
     * carry over tags and links, so the caller keeps the sound instead. */
    keepDictation: (words: string) => {
      if (!tpl) return false;
      const text = fromPayload(saved.payload as never, tpl, saved.target);
      const session = touch(undefined, typist(revisionOf(saved)), "held");
      const body = [text.body, words].filter(Boolean).join(" ");
      const copy = { ...text, body, session, revision: saved.revision };
      if (writing || loadDraft(editKey))
        saveDraft(asideOf(editKey, session.id), { ...copy, kept: { as: "other", at: Date.now() } });
      else saveDraft(editKey, copy);
      return true;
    },
    /** From reading, over the stored record alone. An existing draft always takes the editor's way. */
    saveVoice: (body: string) => {
      const start = revisionOf(saved);
      saveDraft(editKey, {
        ...fromPayload(saved.payload as never, tpl, saved.target),
        body,
        revision: saved.revision,
        session: { ...touch(undefined, typist(start), "ended"), voice: true },
      });
      void landText(qc, editKey, {
        start,
        forms: templates.data,
        labels: knownLabels(links.data),
        waitLabels,
      });
    },
    /** Nothing typed waits here: a deed over the stored text may be offered. */
    idle: () => !(editing || opening || joining || landing(uuid) || loadDraft(editKey)),
    own,
    /** The one line under the title (Meta.tsx), and in the bar when that has gone. */
    said: writing || (editing && alone) ? inWriting : inReading,
    /** Who edits the record now; only in reading, beside who wrote it. */
    live: editing ? null : live,
    /** Why the typed text may not go into its crystal any more: its deeds stand in the place of «Готово». */
    lost,
    /** «Сохранить у себя»: the whole typed text becomes a new own record. */
    takeHome:
      writer && !serverPage
        ? () => {
            const at = document.activeElement;
            // a half-typed tag becomes a tag
            if (at instanceof HTMLElement && at.closest(".editor")) at.blur();
            own.ask({ text: ownText });
          }
        : undefined,
    copy: () => void copyText(textNow().text, t("record.copied")),
    download: () => {
      const { name, text } = textNow();
      saveTextFile(name, text);
    },
    discard,
    editor,
    openJoin,
    /** The joining stands in the place of the page (versions/Joining.tsx). */
    joining: joining && {
      aim: {
        kind: "draft",
        page: saved.ref,
        recordRef: saved.ref,
        names: {
          mine: session.data?.person?.name || t("versions.you"),
          other: waiting.since.join(", ") || t("versions.others"),
        },
        into: waiting.name,
        base: joining.base.id,
        payload: joining.payload,
        onJoined: saveJoined,
      } satisfies JoinAim,
      title: joining.text.label,
      close: () => setJoining(null),
    },
  };
}
