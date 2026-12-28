// Writing over a record (its page keeps only the pencil and the place): when the editor opens and over which text, what
// is typed and not stored yet, a shared text, a save of another meanwhile, and the end of the session. A text begun over
// an older revision goes on over that one; it is joined with what was written since at its end, or by «Объединить…».
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { usePagePlace } from "../../app/tabs/memory";
import { type LangLike, langOf, slotOf } from "../../ui/lang";
import { oneText } from "../../ui/textOf";
import type { OwnTextNow } from "../live/fields";
import { LiveElsewhere, LiveStrip } from "../live/LiveStrip";
import { useEditingMark } from "../live/stream";
import { SHOWN, useTogether } from "../live/Together";
import type { JoinAim } from "../versions/useJoin";
import { readRecord } from "../write/afterOwnSaves";
import {
  authorOf,
  draftKey,
  draftMark,
  dropDraft,
  editKeyOf,
  holdSignIn,
  loadDraft,
  saveDraft,
} from "../write/drafts";
import { endText, type From, landText, type Page, showPage } from "../write/land";
import {
  type Draft,
  type FieldIssues,
  fromPayload,
  toProposal,
  typedSlots,
  upgraded,
} from "../write/proposal";
import { hasPrivate } from "../write/quickDrafts";
import { type Ending, RecordEditor, type RecordEditorProps } from "../write/RecordEditor";
import type { Parts } from "../write/RecordForm";
import { rest, rested, rouse, wake } from "../write/rest";
import { asideOf, asRead, setAside, takeUp, touch, typedOver } from "../write/session";
import { failed, hush, landing, landSaves, packetOf, takeBack } from "../write/submitQueue";
import { within } from "../write/within";
import { takeOwn } from "./arrival";
import type { Rights } from "./rights";
import type { Writing } from "./Ties";
import { useTurn } from "./turn";
import { dropSaid, sourceView, useOverlay, useTyped } from "./typed";
import { useKept } from "./useKept";
import { useOwnVersion } from "./useOwnVersion";

type View = components["schemas"]["RecordView"];
type Payload = Record<string, unknown>;
type Worded = { body?: LangLike | null };
/** «Объединить…» of the typed text. base: the revision it was begun over; text and mark: what is joined, and that it is
 * still the one typed. */
type Joined = { base: string; payload: Payload; text: Draft; mark: string };

/** How long the pencil waits for the answer to one's own save and for the record read after it. */
export const OPEN_MS = 20_000;

export function useWriting(
  saved: View,
  rights: Rights,
  lang: string,
  /** Two versions are joined in the place of the page (versions/Desk.tsx). */
  away: boolean,
) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const uuid = saved.ref.replace(/^(atm|ent):/, "");
  const session = useQuery(q.session());
  const { team, person, shut, writer, serverPage } = rights;
  // «Своя версия» leads here with the editor open, «Объединить…» of the versions with the joining
  const [arrival] = useState(() => takeOwn(saved.ref));
  const came = useRef(arrival === "join" ? null : arrival);
  const place = usePagePlace().__TSR_key;
  // the tab was behind another one with its editor open (write/rest.ts)
  const [editing, changeEditing] = useState(() => !!came.current || rested(place));
  const templates = useQuery({ ...q.templates("atom", saved.crystal?.id), enabled: person });
  // the revision the text in the editor began from, with its payload (read-6 live-moved-0, 2): set when the editor
  // opens; «Вместе», its kept draft and a save alone count from it, never from a newer revision read meanwhile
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
  const waiting = useTyped(saved, writing);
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
  const own = useOwnVersion(view, editing, () => {
    // everything typed here is in the own record: neither copy of it is offered again, nor sent by leaving
    ending.current?.("taken");
    together.dropCopy();
    const left = loadDraft(editKey);
    // but not an «Исходник» that cannot be read: it is kept in «Черновики»
    if (left && !asRead(left)) setAside(editKey, draftMark(editKey), "other");
    else dropDraft(editKey);
  });
  const mayOwn = person && rights.canOwn && !serverPage;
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
  const fromOf = (v: View): Start => {
    const left = typedDraft(v);
    const its = left?.session?.room && left.session.state !== "shared";
    return {
      id: v.revision_id ?? "",
      n: v.revision,
      payload: v.payload as Record<string, unknown>,
      slot: left?.slots?.body ?? slotIn(v.payload),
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
    if (!old) return setFrom(fromOf(saved));
    setFrom(null);
    readAt(old).then(
      (was) => starts.current === mine && setFrom({ ...fromOf(was), old: true }),
      () => {
        if (starts.current !== mine) return;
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
  // «Вместе»: in the open editor of a person, on a server that offers it; the first text goes out on «Вместе». In
  // reading: a shared text left on this computer, and «Вместе» as the pencil and the question in one press
  const bodySlot = from?.slot ?? slotIn(saved.payload);
  const together = useTogether({
    crystal: liveCrystal,
    record: view.ref,
    base: from?.id ? from : null,
    slot: bodySlot,
    began: from?.text,
    open: editing && !!from?.id,
    enabled: editing && person && !!from?.id,
    // a text over an older revision is joined with what was written since first (together-send-1)
    fresh: !from?.old && (loadDraft(editKey)?.revision ?? startAt) === startAt,
    draft: () => {
      const typed = typedDraft();
      const payload = oneText((from?.payload ?? saved.payload) as Record<string, unknown>);
      if (!typed) return payload;
      const old = (payload.body as Record<string, string> | undefined) ?? {};
      return { ...payload, body: { ...old, [bodySlot]: typed.body } };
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
      const next = { ...left, body, session: undefined };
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
    if (!typed) return null;
    // what it was typed over: the fields its form does not show are those of then
    const at = typed.revision ?? saved.revision;
    const was = at === saved.revision ? saved : await readAt(at);
    const base = was.payload as Record<string, unknown>;
    return { payload: typedOver(asRead(typed) ?? typed, base, formOf), base: was.revision_id ?? null };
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
      setJoining({ base: was.revision_id, payload: sent.proposal.payload, text, mark });
    } catch {
      if (pressed.current === mine) failed(t("region.offline"));
    } finally {
      if (pressed.current === mine) setOpening(null);
    }
  };
  /** The joined text goes over exactly the revision it was joined with; false: the record is another again. «Отменить»
   * takes back the joining, not the text. */
  const saveJoined = async (payload: Payload, current: string) => {
    if (!joining) return true;
    const now = await readNow();
    if (now.revision_id !== current) return false;
    const { text, mark } = joining;
    if (draftMark(editKey) !== mark) {
      // it was typed on in another window: that text is not replaced
      failed(t("session.moved"));
      return true;
    }
    const its = touch(text.session, typist(), "apart");
    const former: Draft = { ...text, session: its };
    const kind = String(payload.kind ?? payload.entity_class ?? text.kind);
    saveDraft(editKey, {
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
      asked: text.asked,
      pasted: text.pasted,
      revision: now.revision,
      session: touch(its, typist(fromOf(now))),
    });
    // what stands in <private>…</private> is not in the joined text: the typed one keeps it, aside
    if (hasPrivate(joining.payload))
      saveDraft(asideOf(editKey, its.id), { ...former, kept: { as: "private", at: Date.now() } });
    void endText(qc, editKey, "press", { joined: { toast: t("versions.done.merge"), former } });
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
      if ((e.metaKey || e.ctrlKey) && e.code === "KeyE") {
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
  const goesOn = left?.state === "held" && !!left.room?.others && together.others;
  const join = together.join ?? (together.unsaved ? together.goOn : null);

  /** What stands under the grey line while something goes on: who writes now. */
  const strips = (
    <>
      <LiveStrip
        crystal={liveCrystal}
        record={view.ref}
        editing={editing}
        onTogether={(SHOWN && tpl?.body !== "none" && join) || undefined}
        onOwn={mayOwn ? () => own.ask("own") : undefined}
      />
      {elsewhere && !team.remote && (
        <LiveElsewhere
          crystal={elsewhere.crystal.id}
          crystalName={elsewhere.crystal.name}
          record={elsewhere.ref}
        />
      )}
    </>
  );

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
      initial={
        draft ?? {
          ...fromPayload(saved.payload as never, tpl, saved.target),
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
      together={SHOWN && liveCrystal ? together : undefined}
      // the access may be over: the own service still writes into the personal crystal
      own={
        writer && !serverPage
          ? {
              make: (text) => own.ask({ text }),
              busy: own.busy,
              note:
                own.textQuestion ??
                (own.refusal && (
                  <span className="fielderr" role="alert">
                    {own.refusal}
                  </span>
                )),
            }
          : undefined
      }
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
      const session = touch(undefined, typist(fromOf(saved)), "held");
      const body = [text.body, words].filter(Boolean).join(" ");
      const copy = { ...text, body, session, revision: saved.revision };
      if (writing || loadDraft(editKey))
        saveDraft(asideOf(editKey, session.id), { ...copy, kept: { as: "other", at: Date.now() } });
      else saveDraft(editKey, copy);
      return true;
    },
    /** From reading, over the stored record alone. An existing draft always takes the editor's way. */
    saveVoice: (body: string) => {
      const start = fromOf(saved);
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
    /** The waiting text goes on in its room without this person: no word of it. */
    goesOn,
    own,
    /** «Сохранить у себя»: the typed text that may not go into its crystal any more becomes an own record. */
    takeOwnText: writer && !serverPage ? () => own.ask({ text: ownText }) : undefined,
    editor,
    strips,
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
        base: joining.base,
        payload: joining.payload,
        onJoined: saveJoined,
      } satisfies JoinAim,
      title: joining.text.label,
      close: () => setJoining(null),
    },
  };
}
