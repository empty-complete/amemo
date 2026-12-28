// Writing over a record (its page keeps only the pencil and the place): when the editor opens and over which text, what
// is typed and not stored yet, a shared text, a save of another meanwhile, and the end of the session.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { creditName } from "../../ui/format";
import { langOf, slotOf } from "../../ui/lang";
import { oneText } from "../../ui/textOf";
import { useCrystal } from "../crystals/choice";
import { ChangedLine, LiveElsewhere, LiveStrip } from "../live/LiveStrip";
import { useEditingMark } from "../live/stream";
import { SHOWN, UnsavedBar, useTogether } from "../live/Together";
import { readRecord } from "../write/afterOwnSaves";
import { draftKey, dropDraft, loadDraft, saveDraft } from "../write/drafts";
import { type Draft, type FieldIssues, fromPayload, typedSlots, upgraded } from "../write/proposal";
import { type CaughtUp, type Ending, RecordEditor } from "../write/RecordEditor";
import { asRead, authorOf, touch } from "../write/session";
import { failed, hush, landing, landSaves } from "../write/submitQueue";
import { takeOwn } from "./arrival";
import { DraftConflict } from "./DraftConflict";
import type { Rights } from "./rights";
import { CATCH_UP_MS, dropSaid, useOverlay, useTyped, within } from "./typed";
import { useOwnVersion } from "./useOwnVersion";

type View = components["schemas"]["RecordView"];
type Payload = Record<string, unknown>;

/** The parts a merge takes from the draft alone (amemo/versions/merge.py, the rule own): a change another person made
 * there is not joined by itself. */
const unjoined = (payload: object): string => {
  const p = payload as Record<string, unknown> & { scope?: { visibility?: unknown } };
  return JSON.stringify([p.key, p.provenance, p.confidence, p.scope?.visibility]);
};

/** How long the pencil waits for the answer to one's own save and for the record read after it. */
export const OPEN_MS = 15_000;

export function useWriting(saved: View, rights: Rights, lang: string) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const uuid = saved.ref.replace(/^(atm|ent):/, "");
  const session = useQuery(q.session());
  const { team, person, blocked, writer, serverPage } = rights;
  const { ready } = useCrystal();
  // «Своя версия» leads here with the editor open
  const [arrival] = useState(() => takeOwn(saved.ref));
  const [editing, setEditing] = useState(arrival);
  const templates = useQuery({ ...q.templates("atom", saved.crystal?.id), enabled: person });
  // what was typed is what one reads, from the first letter until the record has it: an old text without a word looked
  // as if nothing was saved. The open editor holds its text itself, and is counted from the stored one
  const writing = editing && !!templates.data;
  const waiting = useTyped(saved, writing);
  const newer = useOverlay(saved, waiting);
  const over = writing ? null : newer;
  const view = over ?? saved;
  const links = useQuery(q.links(view.ref));
  const knownLabels = (l: typeof links.data): Record<string, string> =>
    Object.fromEntries([
      ...(l ?? []).map((x) => [x.other.ref, x.other.label]),
      ...(view.about ?? []).map((a) => [a.ref, a.label]),
    ]);
  const own = useOwnVersion(view, () => {
    // everything typed here is in the own record: neither copy of it is offered again, nor sent by leaving
    ending.current?.("taken");
    together.dropCopy();
    dropDraft(editKey);
  });
  const mayOwn = person && rights.canOwn && !serverPage;
  // the version of a connected cloud crystal: who edits it now is asked only there
  const other = view.versions?.other;
  const elsewhere = other && !other.mine && other.connection !== "disconnected" ? other : null;
  // no issues: a draft that comes back from a merge, not from a refused save
  const [rejected, setRejected] = useState<{
    draft: Draft;
    issues: FieldIssues | null;
    // a disputed place was found: the page may still show the record from before the other's save
    disputed?: boolean;
  } | null>(null);
  // the form of the card is open under the note: the editor would close it with what is typed there. The text of a
  // refused save waits until it is closed
  const cardForm = useRef(false);
  const refusedText = useRef(false);
  refusedText.current = !!rejected && !editing;
  const onCardForm = useCallback((open: boolean) => {
    cardForm.current = open;
    if (!open && refusedText.current) setEditing(true);
  }, []);
  useEffect(() => {
    if (editing) cardForm.current = false;
  }, [editing]);
  const tpl = templates.data?.find((x) => x.code === rights.kind);
  // a draft may have another kind than the stored text: its fields are those of its own form
  const formOf = (code: string) => templates.data?.find((x) => x.code === code) ?? tpl;
  const editKey = waiting.key ?? draftKey("edit", saved.ref);
  /** The draft of this browser. One begun in 0.1.0a19 gets the words that stood outside its text field then; a draft
   * of another revision gets them where it is compared (toProposal). */
  const typedDraft = () => {
    const left = loadDraft(editKey);
    return left?.revision === saved.revision ? upgraded(left, saved.payload as never) : left;
  };
  // the newest text first: a refused save opens with its own draft, and what is typed after it is only in the browser
  const draft = editing ? (typedDraft() ?? rejected?.draft ?? null) : null;
  // who edits («Сейчас»): a cloud record kept in full on the own amemo, or any record on the server page; the pencil
  // tells the others the id of the record, never its text
  const liveCrystal = (serverPage ? !session.data?.off?.includes("live") : !!team.remote?.sync)
    ? view.crystal?.id
    : undefined;
  useEditingMark(liveCrystal, view.ref, editing && person);
  // the editor stays open when another saves meanwhile: «Запись изменилась: Анна» · «Объединить» takes the merge
  // the revision the text in the editor began from, with its payload (read-6 live-moved-0, 2): set when the editor
  // opens and when a merge is taken; «Вместе», its kept draft and a save alone count from it, never from a newer
  // revision read meanwhile
  // slot — the language of the text in the editor, the same until it closes, whatever the screen speaks meanwhile
  type From = { id: string; n: number; payload: Record<string, unknown>; slot: string };
  const [from, setFrom] = useState<From | null>(null);
  /** Who types here, and over what: it lies with the text (Draft.session). */
  const typist = (start: { id: string; n: number } | null = from) => ({
    by: session.data ? authorOf(session.data) : "",
    crystal: saved.crystal?.id ?? null,
    base: start && { id: start.id, n: start.n },
  });
  const slotIn = (payload: View["payload"]) =>
    slotOf(oneText(payload as Payload).body, lang) ?? langOf(lang);
  const fromOf = (v: View): From => ({
    id: v.revision_id ?? "",
    n: v.revision,
    payload: v.payload as Record<string, unknown>,
    slot: typedDraft()?.slots?.body ?? slotIn(v.payload),
  });
  const startRev = from?.n ?? null;
  const [mergeNow, setMergeNow] = useState(false);
  // the editor opened on an «Исходник» that cannot be read: it stays while that is mended, letter by letter
  const [mends, setMends] = useState(false);
  const [editorGen, setEditorGen] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the revision when the editor opened, not every later one
  useEffect(() => {
    setFrom(editing ? fromOf(saved) : null);
    setMergeNow(false);
    setMends(!!draft && !asRead(draft));
  }, [editing]);
  // The editor opens on what is written: one's own save that still waits (its time to undo, or the answer) goes out
  // first, and the record is read again. So a second edit is never begun beside the first one, where it would be
  // joined with it as with another person's text (read-20 live-0, read-21 live-0 … live-3, 5)
  const [opening, setOpening] = useState<{ n: number | null } | null>(null);
  const pressed = useRef(0);
  const closeEditor = () => {
    pressed.current += 1;
    setOpening(null);
    setRejected(null);
    setEditing(false);
  };
  // the end of the text in the open editor: the editor puts it here (RecordEditor)
  const ending = useRef<((how: Ending) => boolean) | null>(null);
  const stays = useRef(false);
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const readNow = () => readRecord(qc, view.ref);
  /** The draft of another revision than this one: the editor would open with a comparison. */
  const oldDraft = (now: number) => {
    const left = rejected ? null : loadDraft(editKey);
    return left?.revision && left.revision !== now ? { ...left, revision: left.revision } : null;
  };
  /** What the record says by now is not compared with it. */
  const drop = async (now: View) => {
    if (!rejected) await dropSaid(qc, editKey, now, templates.data);
  };
  const openEditor = async () => {
    hush(saved.ref);
    pressed.current += 1;
    const mine = pressed.current;
    // a save already answered counts until the record is read again: the screen still shows the text before it
    if (!landing(uuid) && !qc.getQueryState(q.record(view.ref).queryKey)?.isInvalidated) {
      if (oldDraft(saved.revision)) {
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
      // refused: the editor is open again with its text, and nothing is read under it
      if (pressed.current !== mine) return null;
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
  }, [opening, saved.revision]);
  const saveWaits = useRef<(() => boolean) | null>(null);
  const toggle = useRef(() => {});
  toggle.current = () => {
    if (!editing && !opening) void openEditor();
    // what is typed becomes the text of the record. A shared text and a comparison are only closed; while «Записать» of
    // a shared one waits for its answer, nothing new is begun beside it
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
    open: editing && !!from?.id,
    enabled: editing && person && !!from?.id,
    // a draft kept from an older revision than the one the editor opened with waits for the merge (together-send-1)
    fresh: (loadDraft(editKey)?.revision ?? startRev ?? view.revision) === (startRev ?? view.revision),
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
    onOpen: person && !blocked ? () => void openEditor() : undefined,
  });
  const changedMeanwhile = editing && startRev !== null && saved.revision !== startRev;
  // a save refused for a stale revision opens the editor again, and that resets mergeNow before the record is read
  // again: the refusal itself asks for the comparison
  const compares =
    mergeNow || !!rejected?.issues?.stale || !!rejected?.disputed || !(changedMeanwhile || mends);
  // with what is typed in «Исходник»: nothing else would show it, and «Продолжить» writes over the draft
  const conflict = draft && draft.revision !== saved.revision && compares ? asRead(draft) : null;
  stays.current = editing && (!!conflict || !templates.data);
  // «Записать» over a revision another wrote meanwhile (spec «Правка по-старому рядом»): three texts are joined, and
  // without a disputed place the result goes out in the same press, over exactly the revision it was joined with. A
  // disputed place opens the comparison. Any doubt (no answer, the record moved again): the text goes as it is, and
  // the check of its revision decides, so nothing another person wrote is ever replaced
  type Joined = { go: CaughtUp } | { ask: Draft };
  const join = async (payload: Record<string, unknown>, typed: Draft, start: From): Promise<Joined> => {
    // begun over an older record than the editor opened with (an «Исходник» mended in it): it is compared now
    if (typed.revision !== start.n) return { ask: typed };
    const now = await readNow();
    if (now.revision === start.n) return { go: {} };
    const joined = data(
      await api.POST("/records/{ref}/versions/draft/preview", {
        params: { path: { ref: view.ref } },
        body: { base_revision: start.id, payload },
      }),
    );
    if (joined.heads.other !== now.revision_id) return { go: {} };
    if (joined.places.length) return { ask: { ...typed, revision: joined.base?.n ?? start.n } };
    return unjoined(now.payload) === unjoined(start.payload)
      ? { go: { payload: joined.result.payload, base_revision: now.revision } }
      : { go: {} };
  };
  const catchUp = async (payload: Record<string, unknown>, typed: Draft) => {
    if (!from?.id) return {};
    const mine = pressed.current;
    const asIs: Joined = { go: {} };
    const found = await within(
      join(payload, typed, from).catch(() => asIs),
      CATCH_UP_MS,
      asIs,
    );
    if ("go" in found) return found.go;
    // the pencil was pressed meanwhile: it opens what there is to compare itself. Whoever left the page finds a line
    if (pressed.current !== mine) return null;
    setRejected({ draft: found.ask, issues: null, disputed: true });
    if (!cardForm.current) setEditing(true); // else the line over the note says it
    return null;
  };
  useEffect(() => {
    if (!person) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.code === "KeyE") {
        e.preventDefault();
        // an open editor closes also when the record cannot be changed any more
        if (!blocked || editing) toggle.current();
      }
    };
    // захват: Ctrl+E переключает чтение и правку и тогда, когда фокус в тексте редактора
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [person, blocked, editing]);
  const kept = SHOWN && !editing && !!together.unsaved;

  /** What stands under the grey line while something goes on: who writes now, and a shared text left here. */
  const strips = (
    <>
      {/* first: what is not written yet. The open editor has the same line above its text */}
      {kept && <UnsavedBar together={together} />}
      <LiveStrip
        crystal={liveCrystal}
        record={view.ref}
        editing={editing}
        onTogether={(SHOWN && tpl?.body !== "none" && together.join) || undefined}
        onOwn={mayOwn ? () => own.ask("own") : undefined}
      />
      {elsewhere && !team.remote && (
        <LiveElsewhere
          crystal={elsewhere.crystal.id}
          crystalName={elsewhere.crystal.name}
          record={elsewhere.ref}
        />
      )}
      {/* a shared text takes the other's save in by itself */}
      {changedMeanwhile && !conflict && !together.showing && (
        <ChangedLine
          name={creditName(view.credit, t)}
          onMerge={() => {
            if (ending.current?.("compared") !== false) setMergeNow(true);
          }}
        />
      )}
    </>
  );

  /** The text in writing. under: the grey line, which keeps its place under the title. */
  const editor = (under: ReactNode, onSelection: (value: string, from: number, to: number) => void) =>
    conflict ? (
      <>
        {under}
        <DraftConflict
          view={saved}
          draft={conflict}
          template={formOf(conflict.kind)}
          // never stamp the stale draft with the new revision: the next save would replace the other change
          resume={(merged) => {
            const current: Draft = merged
              ? // the records picked for [[Name]] stay picked after the merge
                {
                  ...fromPayload(
                    merged as never,
                    formOf(String(merged.kind)),
                    view.target,
                    undefined,
                    typedSlots(conflict),
                    saved.payload as never,
                  ),
                  wiki: conflict.wiki,
                  links: conflict.links,
                  revision: saved.revision,
                }
              : { ...conflict, revision: saved.revision };
            // what was compared is a text of now: leaving right after it does not keep it back
            current.session = touch(conflict.session, typist(fromOf(saved)));
            saveDraft(editKey, current);
            setRejected({ draft: current, issues: null });
            // the editor opens again on the merged text, from the revision it was merged with
            setFrom(fromOf(saved));
            setMergeNow(false);
            setEditorGen((g) => g + 1);
          }}
          discard={() => {
            dropDraft(editKey);
            closeEditor();
          }}
        />
      </>
    ) : (
      <RecordEditor
        under={under}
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
        waitLabels={async () => knownLabels(await qc.ensureQueryData(q.links(view.ref)))}
        onBodySelection={onSelection}
        recordId={view.ref}
        // the fields the form does not show come from the revision the text began from, as its tags do
        base={(from?.payload ?? saved.payload) as never}
        draftKey={editKey}
        session={{
          of: typist(),
          // until the crystals are known, a quick Esc could show others half a sentence
          seen: serverPage || !!team.remote || !ready,
          name: serverPage || team.remote ? saved.crystal?.name : undefined,
          end: ending,
          stays,
          here,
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
        catchUp={catchUp}
        waits={saveWaits}
        issues={rejected?.issues}
        refused={!!rejected?.issues}
        onQueued={closeEditor}
        onCancel={closeEditor}
        onRejected={(draft, issues) => {
          if (issues.stale) {
            void qc.invalidateQueries({ queryKey: q.record(saved.ref).queryKey });
            setMergeNow(true);
          }
          pressed.current += 1;
          setOpening(null);
          setRejected({ draft, issues });
          if (!cardForm.current) setEditing(true); // else the line over the note says it
        }}
      />
    );

  return {
    /** What the page shows: the stored record, or the text typed over it that is not stored yet. */
    view,
    /** The typed text stands on the page. */
    over: !!over,
    links: links.data,
    editing,
    /** The forms have come: the editor stands in the place of the text. */
    writing,
    opening: !!opening,
    /** The pencil and «Готово». */
    toggle: () => toggle.current(),
    openEditor: () => void openEditor(),
    waiting,
    editKey,
    /** Nothing typed waits here: a deed over the stored text may be offered. */
    idle: () => !(editing || opening || rejected || landing(uuid) || loadDraft(editKey)),
    /** A shared text left on this computer is said first, and alone. */
    kept,
    onCardForm,
    own,
    editor,
    strips,
  };
}
