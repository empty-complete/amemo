import { Button, Dropdown, Label } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { usePagePlace } from "../../app/tabs/memory";
import { creditName, formatDate } from "../../ui/format";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { type Lang, langOf, pickText, slotOf } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { StatusText } from "../../ui/StatusText";
import { namedLinks, wikiRef, wikiTitles } from "../../ui/textMarks";
import {
  oneText,
  ownDescription,
  placeOf,
  summaryOf,
  type TextField,
  type TextPlace,
  textOf,
  textPieces,
  wholePieces,
  wholeText,
} from "../../ui/textOf";
import { useCopy } from "../../ui/useCopy";
import {
  type Entry,
  launchContext,
  moveSelected,
  ownerKey,
  type Source,
  selectionRange,
  showContext,
} from "../chat/context";
import { useCrystal } from "../crystals/choice";
import { MoveCrystalDialog } from "../crystals/MoveCrystalDialog";
import type { OwnTextNow } from "../live/fields";
import { ChangedLine, LiveElsewhere, LiveStrip } from "../live/LiveStrip";
import { useEditingMark } from "../live/stream";
import { SHOWN, UnsavedBar, useTogether } from "../live/Together";
import { kindLabel, recordPath } from "../records/RecordList";
import { DiffFields } from "../review/DiffFields";
import { fieldDiff } from "../review/diff";
import { PublishDialog } from "../team/lazy";
import { useRecordTeam } from "../team/RecordSync";
import { publishTargets, writeGate } from "../team/state";
import { mayDeviate, useKindsOf } from "../team-work/allowed";
import { RecordParts, ReplacementChain, SupersededBar } from "../team-work/RecordParts";
import { tidied } from "../text/textForm";
import { useTidy } from "../text/useTidy";
import { DraftMerge, VersionsView } from "../versions/lazy";
import { VersionBar } from "../versions/VersionBar";
import { landOwnSaves, readRecord } from "../write/afterOwnSaves";
import {
  authorOf,
  draftKey,
  draftMark,
  dropDraft,
  editKeyOf,
  holdSignIn,
  loadDraft,
  saveDraft,
  useWaiting,
} from "../write/drafts";
import { type From, type Page, showPage } from "../write/land";
import { MoveDialog } from "../write/MoveDialog";
import {
  type Draft,
  type FieldIssues,
  fromPayload,
  type Template,
  toProposal,
  typedSlots,
  upgraded,
} from "../write/proposal";
import { type Ending, RecordEditor } from "../write/RecordEditor";
import { rest, rested, rouse, wake } from "../write/rest";
import { namesThing } from "../write/SameNameHint";
import { asRead, setAside, takeUp, touch, typedOver } from "../write/session";
import { hush, landing, landSaves, packetOf, takeBack } from "../write/submitQueue";
import { within } from "../write/within";
import { AgentView } from "./AgentView";
import { arriveOwn, takeOwn } from "./arrival";
import type { WikiTarget } from "./Body";
import { type Content, RecordContent } from "./Content";
import { type DerivedDialog, DerivedWidget } from "./Derived";
import { DistinctMarks } from "./DistinctMarks";
import { recordToDocument } from "./doc";
import { KindWidget } from "./Kind";
import { MergedBar } from "./MergedBar";
import { type Payload, Properties, valueLine } from "./Properties";
import { MentionsWidget, PropertyView } from "./PropertyView";
import { RecordText } from "./RecordText";
import { wikiTarget } from "./ref";
import { SessionLine } from "./SessionLine";
import { SidePanel } from "./SidePanel";
import { TitleProposal } from "./TitleProposal";
import { preloadEditor, useTurn } from "./turn";
import { dropSaid, useOverlay, useTyped } from "./typed";
import { versionsTip } from "./versionsTip";
import { AttachmentsWidget, LinksWidget, SimilarWidget, SourcesWidget } from "./Widgets";
import "./record.css";
import { AuthorCheck, CreditAuthor } from "../../ui/Author";
import { Exposure, needsExposure } from "../versions/Exposure";

const SourceView = lazy(() => import("./SourceView"));
const MergeDialog = lazy(() => import("./MergeDialog"));
/** What Catalyst did at the words of a note and what he asks: only a record that has it loads this. */
const CatalystNotes = lazy(() => import("./CatalystNotes"));
/** A record of kind document opens as a card (literature, lit-18): its own screen, loaded on request. */
const CardPage = lazy(() => import("../documents/card/CardPage"));

/** The parts of a record a person writes that the card screen does not show. */
const OWN_PARTS = [
  "body",
  "summary_plain",
  "description",
  "content",
  "tags",
  "attachments",
  "about",
  "aliases",
  "codes",
  "qualifiers",
  "basis",
  "derived_from",
  "scope",
  "valid_from",
  "valid_to",
  "external_ids",
  "edition_of",
];

const filled = (v: unknown): boolean =>
  v != null &&
  v !== "" &&
  !(Array.isArray(v) && v.length === 0) &&
  !(typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);

/** The person's own service: the card addresses (/documents/…) are off on a team server and in a shared service. */
const ownService = (s: { owner?: boolean; role?: unknown } | undefined) => !!s?.owner && !s.role;

/** How long the pencil waits for the answer to one's own save (submitQueue.ANSWER_MS) and for the record read after
 * it. */
export const OPEN_MS = 20_000;

/** The service answered that the record is not there for this person. Any other failure of a reading (no connection, a
 * fault of the service) leaves the record on the screen: an editor may be open in it (read-22 editor-2). */
const gone = (e: unknown) => e instanceof ApiError && [403, 404, 410].includes(e.status);

/** A record of kind document opens as the card screen alone only when that screen shows all of it: a text, a quote, a
 * tag or another part a person wrote keeps the note, and the card is drawn inside it (lit-18, «Не сломать»). `open` —
 * that screen is open now: «Ещё файл» on it joins the spare card of the file, whose name becomes another name of this
 * record, and the answer of the press must not go away with the screen. */
function cardOnly(view: View, open: boolean): boolean {
  const p = view.payload as Record<string, unknown>;
  if (p.kind !== "document") return false;
  if (OWN_PARTS.some((k) => !(open && k === "aliases") && filled(p[k]))) return false;
  return !view.sources.some((s) => s.quote) && !view.attachments?.length;
}

type View = components["schemas"]["RecordView"];
export type RecordMode = "human" | "source" | "agent" | "versions";

/** Ссылки [[названий]] текста по точному названию записи или объекта: название (в нижнем регистре) → ref. Один
 * запрос на текст (подсказки службы по каждому названию), без useQueries — он тяжёлый для основного куска. */
function useWikiRefs(body: string): Record<string, string> {
  const qc = useQueryClient();
  const labels = useMemo(() => [...new Set(namedLinks(body))], [body]);
  const found = useQuery({
    queryKey: ["wiki-refs", labels],
    enabled: labels.length > 0,
    staleTime: 15_000,
    queryFn: async () => {
      const out: Record<string, string> = {};
      for (const l of labels)
        for (const name of wikiTitles(l)) {
          const key = name.toLowerCase();
          const items = (await qc.fetchQuery(q.pick("atom", name)).catch(() => ({ items: [] }))).items ?? [];
          const hit = items.find((h) => (h.label ?? "").trim().toLowerCase() === key);
          if (!hit) continue;
          out[key] = hit.ref;
          break;
        }
      return out;
    },
  });
  return found.data ?? EMPTY;
}
const EMPTY: Record<string, string> = {};
/** Characters of an open record that go to Catalyst: as much as a selection by hand may hold (the service keeps the
 * same limit for a whole record). */
const WHOLE_RECORD = 4000;

function Crumbs({ view }: { view: View }) {
  const { t } = useTranslation();
  const chain = [...(view.ancestors ?? []), ...(view.about ?? []).slice(0, 1)];
  // the empty place keeps its width, so the status and the buttons stay at the right edge
  if (!chain.length) return <span className="crumbs" />;
  return (
    <nav className="crumbs" aria-label={t("record.about")}>
      {chain.map((c, i) => (
        <span key={c.ref}>
          {i > 0 && <span aria-hidden="true"> / </span>}
          <Link {...recordPath(c.ref)}>{c.label}</Link>
        </span>
      ))}
    </nav>
  );
}

function DraftConflict({
  view,
  draft,
  template,
  resume,
  discard,
}: {
  view: View;
  draft: Draft;
  template?: Template;
  /** merged: the body of the three-way merge; absent only when the saved text did not change since the draft */
  resume: (merged?: Record<string, unknown>) => void;
  discard: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const base = view.payload as Record<string, unknown>;
  const changes = fieldDiff(base, toProposal(draft, template, { recordId: view.ref, base }).proposal.payload);
  const [merging, setMerging] = useState<{ base: string; payload: Record<string, unknown> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  // «Продолжить»: the revision the draft started from, the saved text and the draft are merged as three texts
  const goOn = async () => {
    setBusy(true);
    setFailure("");
    try {
      const started = data(
        await api.GET("/records/{ref}", {
          params: { path: { ref: view.ref }, query: { revision: draft.revision ?? 1 } },
        }),
      );
      const was = started.payload as Record<string, unknown>;
      if (JSON.stringify(was) === JSON.stringify(base)) return resume();
      if (!started.revision_id) throw new Error("revision_id");
      setMerging({
        base: started.revision_id,
        payload: toProposal(draft, template, { recordId: view.ref, base: was }).proposal.payload,
      });
    } catch (e) {
      setFailure(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  if (merging)
    return (
      <section className="widget" aria-label={t("record.draft_conflict")}>
        <Suspense fallback={<RegionState state="loading" />}>
          <DraftMerge
            recordRef={view.ref}
            base={merging.base}
            payload={merging.payload}
            otherName={t("record.saved_text")}
            onCancel={() => setMerging(null)}
            onMerged={(payload, current) => {
              if (view.revision_id && current !== view.revision_id) {
                // saved again meanwhile: read the record and merge once more
                setMerging(null);
                setFailure(t("record.draft_moved"));
                void qc.invalidateQueries({ queryKey: ["record", view.ref] });
                return;
              }
              resume(payload);
            }}
          />
        </Suspense>
      </section>
    );
  return (
    <section className="widget" aria-label={t("record.draft_conflict")}>
      <h2>{t("record.draft_conflict")}</h2>
      <p>{t("record.draft_conflict_help", { n: view.revision })}</p>
      {changes.length ? <DiffFields changes={changes} /> : <p>{t("record.same_versions")}</p>}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <div className="hist__acts">
        <Button onPress={() => void goOn()} isPending={busy} isDisabled={busy}>
          {t("record.resume_draft")}
        </Button>
        <Button variant="outline" onPress={discard} isDisabled={busy}>
          {t("record.drop_old_draft")}
        </Button>
      </div>
    </section>
  );
}

function Note({ view: saved, mode }: { view: View; mode: RecordMode }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const uuid = saved.ref.replace(/^(atm|ent):/, "");
  const session = useQuery(q.session());
  // человек правит любую запись: правка — новая ревизия от его имени, история остаётся; правка записи
  // модели статус не меняет (подтверждают проверкой)
  // a team crystal: a reader writes nothing; without the server, a record the server knows does not change
  const team = useRecordTeam(saved.ref, saved.crystal?.id);
  const person = !!session.data?.can_write && session.data.agent.startsWith("person:") && !team.read;
  const blocked = !!team.change;
  // what is typed without the server waits on this computer until it is there: the pencil asks for no connection
  const shut = blocked && team.change !== "needs_server";
  // «Своя версия» leads here with the editor open, and a line about what the record is
  const [arrival] = useState(() => takeOwn(saved.ref));
  const place = usePagePlace().__TSR_key;
  // the tab was behind another one with its editor open (write/rest.ts)
  const [editing, changeEditing] = useState(() => !!arrival || rested(place));
  const templates = useQuery({
    ...q.templates("atom", saved.crystal?.id),
    enabled: person,
  });
  // what was typed is what one reads, from the first letter until the record has it: an old text without a word looked
  // as if nothing was saved. The open editor holds its text itself, and is counted from the stored one
  const writing = editing && !!templates.data;
  const waiting = useTyped(saved, writing);
  const editKey = waiting.key ?? draftKey("edit", saved.ref);
  const turn = useTurn(`${place}/${editKey}`, editKey, writing, changeEditing, person);
  const { setEditing } = turn;
  const newer = useOverlay(saved, waiting);
  const over = writing ? null : newer;
  const view = over ?? saved;
  const p = view.payload as unknown as Payload;
  const vocab = useQuery(q.vocab("kind", view.crystal?.id));
  const links = useQuery(q.links(view.ref));
  const knownLabels = (l: typeof links.data): Record<string, string> =>
    Object.fromEntries([
      ...(l ?? []).map((x) => [x.other.ref, x.other.label]),
      ...(view.about ?? []).map((a) => [a.ref, a.label]),
    ]);
  const [active, setActive] = useState(0);
  const own = person && session.data?.agent === (view.credit ? view.credit.writer : view.agent);
  const [note, setNote] = useState(arrival?.text ?? "");
  const [moving, setMoving] = useState(false);
  // «Перенести в кристалл»: a person, and another crystal to go to
  const [toCrystal, setToCrystal] = useState(false);
  const { crystals } = useCrystal();
  // a record the server has stays in its cloud crystal (a personal copy takes it out); nothing goes into a cloud
  // crystal but by publishing, so only crystals without a server are targets
  const cloudKnown = !!team.remote && team.rec?.state !== "unsent" && team.rec?.state !== "rejected";
  const canCrystal =
    person && !cloudKnown && !!view.crystal && crystals.some((c) => !c.remote && c.id !== view.crystal?.id);
  // «Объединить с…»: человек, действующая запись вида, который называет вещь (дубликаты)
  const [merging, setMerging] = useState(false);
  const kindEntry = (vocab.data as { code: string; naming?: string; family?: string }[] | undefined)?.find(
    (e) => e.code === String((view.payload as { kind?: string }).kind ?? ""),
  );
  const live = ["draft", "needs_review", "auto_verified", "verified"].includes(view.status);
  const canMerge = person && live && namesThing(kindEntry);
  const allowedHere = useKindsOf(view.crystal?.id);
  // «Записать отклонение»: эта запись становится тем, что «было»; отклонение пишется в её кристалл
  const canDeviate = mayDeviate({
    person,
    live,
    kind: String((view.payload as { kind?: string }).kind ?? ""),
    create: writeGate(team.remote).create,
    allowed: allowedHere,
  });
  // «Опубликовать в кристалл…»: a cloud crystal that takes new records from this person and holds no version of the
  // record yet (net-2: a record of one cloud crystal goes into a second one as its own version; both rows stay)
  const [publishing, setPublishing] = useState(false);
  const held = view.versions?.held ?? [];
  const writer = !!session.data?.can_write && !!session.data?.agent.startsWith("person:");
  const ownOfCloud = team.remote && view.versions?.other?.mine ? view.versions.other.ref : null;
  // the version of a connected cloud crystal: who edits it now is asked only there
  const other = view.versions?.other;
  const elsewhere = other && !other.mine && other.connection !== "disconnected" ? other : null;
  const [publishRef, setPublishRef] = useState<string | null>(null);
  const canPublish =
    publishTargets(crystals as never, held).length > 0 &&
    (team.remote ? writer && (!!ownOfCloud || !!view.versions?.can.own) : person);
  // «Вести свою версию» (replaces «Сделать личную копию»): a record of a cloud crystal that has no own version yet;
  // the own version is a record of the main personal crystal paired with this one. Every role, a person of the app
  const canOwn =
    !!session.data?.agent.startsWith("person:") &&
    (view.versions ? view.versions.can.own : !!team.remote && live && !!session.data?.can_write);
  // the cloud text goes into the main personal crystal: a chat or the Catalyst that reads it is named first
  const [askOwn, setAskOwn] = useState<false | "own" | "publish" | { text: OwnTextNow }>(false);
  // the same from a shared text that is over here (text): its question and its refusal stand beside its button. The
  // text is taken when it is sent: more may be typed while the question waits
  const [owning, setOwning] = useState(false);
  const [ownFailed, setOwnFailed] = useState("");
  const ownVersion = async (then?: "publish" | { text: OwnTextNow }) => {
    setOwnFailed("");
    setOwning(true);
    const shared = typeof then === "object";
    try {
      const text = shared ? await then.text() : null;
      if (shared && !text) return;
      const made = data(
        await api.POST("/records/{ref}/versions/own", {
          params: { path: { ref: view.ref } },
          body: text ? { payload: text.payload, ...(text.base ? { base: text.base } : {}) } : {},
        }),
      );
      // новая запись — в списках, папках, счётчиках и на карте сразу, без ожидания перечитывания (M5, M10)
      void qc.invalidateQueries();
      if (then === "publish") {
        // the own version goes into the second crystal; this cloud row stays in its own
        setPublishRef(made.ref);
        setPublishing(true);
        return;
      }
      const apart = !!text && made.created !== false && !made.answer;
      arriveOwn(
        made.ref,
        [
          made.created === false
            ? t("version.own_existing")
            : t(apart ? "version.own_apart" : "version.own_made"),
          // a deviation cannot keep its «было» in a personal crystal: say what it became and that it waits
          made.kind_changed ? t("version.own_note") : "",
          made.status === "needs_review" ? t("version.own_review") : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
      if (text) {
        // everything typed here is in the own record: neither copy of it is offered again, nor sent by leaving
        ending.current?.("taken");
        together.dropCopy();
        const left = loadDraft(editKey);
        // but not an «Исходник» that cannot be read: it is kept in «Черновики»
        if (left && !asRead(left)) setAside(editKey, draftMark(editKey), "other");
        else dropDraft(editKey);
      }
      navigate({ to: "/atom/$ref", params: { ref: made.ref } });
    } catch (e) {
      const why = errorText(e, t("region.offline"));
      if (shared && editing) setOwnFailed(why);
      else setNote(why);
    } finally {
      setOwning(false);
    }
  };
  /** «Взять себе»: the typed text that may not go into its crystal any more becomes an own record. */
  const takeOwnText = () => {
    const text: OwnTextNow = async () => {
      const typed = loadDraft(editKey);
      if (!typed) return null;
      // what it was typed over: the fields its form does not show are those of then
      const at = typed.revision ?? saved.revision;
      const was = at === saved.revision ? saved : await qc.fetchQuery(q.recordAt(saved.ref, at));
      const base = was.payload as Record<string, unknown>;
      return { payload: typedOver(asRead(typed) ?? typed, base, formOf), base: was.revision_id ?? null };
    };
    if (needsExposure(view.versions?.exposes)) setAskOwn({ text });
    else void ownVersion({ text });
  };
  const openVersions = (at?: string, step?: "merge", base?: "taken") =>
    navigate({
      to: "/atom/$ref",
      params: { ref: view.ref },
      search: {
        view: "versions",
        ...(at ? { at } : {}),
        ...(step ? { step } : {}),
        ...(base ? { base } : {}),
      } as never,
    });
  const [derived, setDerived] = useState<DerivedDialog>(null);
  // split and group are the owner's actions on an atom (the service checks the signed-in owner again)
  const owner = person && !!session.data?.can_write && mode === "human";
  // a text that is compared, or comes back from it
  const [rejected, setRejected] = useState<{
    draft: Draft;
    issues: FieldIssues | null;
    // a disputed place was found: the page may still show the record from before the other's save
    disputed?: boolean;
  } | null>(null);
  // the form of the card is open under the note: the editor would close it with what is typed there. A text to compare
  // waits until it is closed
  const cardForm = useRef(false);
  const refusedText = useRef(false);
  refusedText.current = !!rejected && !editing;
  const onCardForm = useCallback(
    (open: boolean) => {
      cardForm.current = open;
      if (!open && refusedText.current) setEditing(true);
    },
    [setEditing],
  );
  useEffect(() => {
    if (editing || mode !== "human") cardForm.current = false;
  }, [editing, mode]);
  const kindCode = String((view.payload as { kind?: string }).kind ?? "");
  // «Перепроверить»: Catalyst looks again only where he may write, and once is enough
  const waitsLook = !!saved.marks?.some((m) => m.kind === "again" && m.state === "open");
  const canLook =
    person && live && !team.remote && kindCode !== "document" && ownService(session.data) && !waitsLook;
  // an answer stays in the place of its question for a moment, when nothing else is left there
  const noted = useRef(false);
  noted.current ||= !!saved.catalyst || !!saved.marks?.length;
  const tpl = templates.data?.find((x) => x.code === kindCode);
  // a draft may have another kind than the stored text: its fields are those of its own form
  const formOf = (code: string) => templates.data?.find((x) => x.code === code) ?? tpl;
  /** The draft of this browser. One begun in 0.1.0a19 gets the words that stood outside its text field then; a draft
   * of another revision gets them where it is compared (toProposal). */
  const typedDraft = () => {
    const left = loadDraft(editKey);
    return left?.revision === saved.revision ? upgraded(left, saved.payload as never) : left;
  };
  // the newest text first: what is typed after a comparison is only in the browser
  const draft = editing ? (typedDraft() ?? rejected?.draft ?? null) : null;
  // who edits («Сейчас»): a cloud record kept in full on the own amemo, or any record on the server page; the pencil
  // tells the others the id of the record, never its text
  const serverPage = !!session.data?.role;
  const liveCrystal = (serverPage ? !session.data?.off?.includes("live") : !!team.remote?.sync)
    ? view.crystal?.id
    : undefined;
  useEditingMark(liveCrystal, view.ref, editing && person);
  // the editor stays open when another saves meanwhile: «Запись изменилась: Анна» · «Объединить» takes the merge
  // the revision the text in the editor began from, with its payload (read-6 live-moved-0, 2): set when the editor
  // opens and when a merge is taken; «Вместе», its kept draft and a save alone count from it, never from a newer
  // revision read meanwhile
  // slot — the language of the text in the editor, the same until it closes, whatever the screen speaks meanwhile
  const [from, setFrom] = useState<(From & { slot: string }) | null>(null);
  /** Who types here, and over what: it lies with the text (Draft.session). */
  const typist = (start: { id: string; n: number } | null = from) => ({
    by: session.data ? authorOf(session.data) : "",
    crystal: saved.crystal?.id ?? null,
    base: start && { id: start.id, n: start.n },
  });
  const slotIn = (payload: View["payload"]) =>
    slotOf(oneText(payload as unknown as Payload).body, lang) ?? langOf(lang);
  const fromOf = (v: View) => ({
    id: v.revision_id ?? "",
    n: v.revision,
    payload: v.payload as Record<string, unknown>,
    slot: typedDraft()?.slots?.body ?? slotIn(v.payload),
  });
  const startRev = from?.n ?? null;
  const [mergeNow, setMergeNow] = useState(false);
  // the editor opened on an «Исходник» that cannot be read: it stays while that is mended, letter by letter
  const [mends, setMends] = useState(false);
  // «Исправить»: what the service did not take, at its fields
  const [faults, setFaults] = useState<FieldIssues | null>(null);
  const [editorGen, setEditorGen] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the revision when the editor opened, not every later one
  useEffect(() => {
    setFrom(editing ? fromOf(saved) : null);
    setMergeNow(false);
    setMends(!!draft && !asRead(draft));
    setFaults(draft?.session?.issues ?? null);
    if (!editing) return;
    // it is typed here from now on, wherever it was before
    takeUp(editKey);
    rouse(editKey);
  }, [editing]);
  // The editor opens on what is written: one's own save that is on its way goes first, and the record is read again. So
  // a second edit is never begun beside the first one, where it would be joined with it as with another person's text
  // (read-20 live-0, read-21 live-0 … live-3, 5). Within its time to undo the text is taken back: it is one edit still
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
  /** The draft of another revision than this one: the editor would open with a comparison. */
  const oldDraft = (now: number) => {
    const left = rejected ? null : loadDraft(editKey);
    return left?.revision && left.revision !== now ? { ...left, revision: left.revision } : null;
  };
  /** What the record says by now is not compared with it. */
  const drop = async (now: View) => {
    if (!rejected) await dropSaid(qc, editKey, now, templates.data);
  };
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
      if (oldDraft(saved.revision)) {
        setOpening({ n: null });
        await drop(saved);
        if (pressed.current !== mine) return;
        setOpening(null);
      }
      return setEditing(true);
    }
    setNote("");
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
      setNote(t(found === "late" ? "record.no_answer" : "region.offline"));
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
    onOpen: person && !shut ? () => void openEditor() : undefined,
  });
  const changedMeanwhile = editing && startRev !== null && saved.revision !== startRev;
  // a save refused for a stale revision opens the editor again, and that resets mergeNow before the record is read
  // again: the refusal itself asks for the comparison
  const compares =
    mergeNow || !!rejected?.issues?.stale || !!rejected?.disputed || !(changedMeanwhile || mends);
  // with what is typed in «Исходник»: nothing else would show it, and «Продолжить» writes over the draft
  const conflict = draft && draft.revision !== saved.revision && compares ? asRead(draft) : null;
  stays.current = editing && (!!conflict || !templates.data);
  // the text of this page, sent from here or from its line, has to be compared (write/land.ts). The pencil pressed
  // meanwhile opens what there is to compare itself
  const compare = useRef<Page["onApart"]>(() => {});
  compare.current = (typed, issues) => {
    if (opening) return;
    if (issues?.stale) {
      void qc.invalidateQueries({ queryKey: q.record(saved.ref).queryKey });
      setMergeNow(true);
    }
    pressed.current += 1;
    setRejected({ draft: typed, issues, disputed: !issues });
    if (!cardForm.current) setEditing(true); // else the line over the note says it
  };
  useEffect(() => showPage(saved.ref, { onApart: (typed, why) => compare.current(typed, why) }), [saved.ref]);
  // a lost sign-in does not cover a text that waits here (SignIn)
  const waitsHere = useRef(false);
  waitsHere.current = !!waiting.draft && !["written", "shared"].includes(waiting.draft.session?.state ?? "");
  useEffect(() => holdSignIn(() => waitsHere.current), []);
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
  const { copy, message } = useCopy(t("record.copy_failed"));
  // «Поправить оформление»: counted when «⋯» opens, and offered only for a text that has something to tidy. Not
  // while a typed text waits; a text of a cloud crystal is changed in the editor, with its author's signature
  const tidyText = useTidy();
  const [untidy, setUntidy] = useState(false);
  const canTidy = person && untidy && !team.remote && !serverPage;
  const lookTidy = () => {
    const waits = editing || opening || rejected || landing(uuid) || loadDraft(editKey);
    setUntidy(!waits && !!tidied(saved.payload));
  };
  const doc = useMemo(() => recordToDocument(p, view.about, view.sources as never, lang), [p, view, lang]);
  const kind = p.kind ?? "";
  const label = pickText(p.label, lang);
  const main = p.content?.values?.[0];

  // [[название]] ведёт на запись: из связей и «О чём», иначе — запись или объект с тем же названием в базе (как в
  // Obsidian); не нашлось — поиск
  const wiki = useWikiRefs(wholeText(p, lang));
  const target = useCallback(
    (to: string): WikiTarget => {
      for (const title of wikiRef(to) ? [] : wikiTitles(to)) {
        const key = title.toLowerCase();
        const hit =
          links.data?.find((x) => x.other.label.trim().toLowerCase() === key)?.other.ref ??
          view.about?.find((a) => a.label.trim().toLowerCase() === key)?.ref ??
          wiki[key];
        if (hit) return recordPath(hit);
      }
      return wikiTarget(to);
    },
    [links.data, view.about, wiki],
  );
  const setMode = (m: RecordMode) =>
    navigate({
      to: ".",
      search: (s: object) => ({ ...s, view: m === "human" ? undefined : m }) as never,
      replace: true,
    });

  const pending = view.open_items.find((i) => i.state === "queued" || i.state === "claimed");
  const summary = summaryOf(p, lang);
  const body = textOf(p, lang);
  const scopeKey = ownerKey(session.data?.base, session.data?.agent);
  // what stands for the whole record in the chat: its text, a piece for each field that holds a part of it, else its
  // summary, else its title (as orchestrator.whole of the service)
  const whole = useMemo(() => {
    const text: { field: Source["field"]; slot: Lang | null; text: string }[] = wholePieces(p, lang);
    const other = (["summary_plain", "label"] as const).find((x) => pickText(p[x], lang));
    return text.length || !other
      ? text
      : [{ field: other, slot: slotOf(p[other], lang), text: pickText(p[other], lang) }];
  }, [p, lang]);
  const [picked, setPicked] = useState<{ key: string; entry: Entry } | null>(null);
  const contextKey = JSON.stringify([view.ref, view.revision, editing, whole, scopeKey]);
  const noteSource = useMemo(
    () =>
      view.crystal
        ? { atom: uuid, crystal: view.crystal.id, number: view.revision, revision: view.revision_id }
        : null,
    [uuid, view.crystal, view.revision, view.revision_id],
  );
  const pick = useCallback(
    (place: TextPlace | null, unsaved: string, anew = true) => {
      const entry: Entry | null = unsaved
        ? { kind: "draft", atom: uuid, quote: unsaved }
        : place && noteSource
          ? {
              kind: "source",
              source: { ...noteSource, ...place },
              title: label || undefined,
            }
          : null;
      setPicked((was) => {
        // a letter of another person selects nothing: what was dropped stays so, and what went with a question too
        if (!entry || (!anew && !was)) return null;
        if (!anew && was) moveSelected(was.entry, entry);
        return { key: contextKey, entry };
      });
    },
    [contextKey, uuid, noteSource, label],
  );
  // once the selection is dropped, its words go with no question. A press into the field of the talk or on a question
  // offered there drops it too, but that is how one asks about them
  const holds = !!picked;
  useEffect(() => {
    if (!holds) return;
    const drop = () => {
      if (document.getSelection()?.isCollapsed === false) return;
      if (!document.activeElement?.closest(".chat-compose, .asks")) setPicked(null);
    };
    document.addEventListener("selectionchange", drop);
    return () => document.removeEventListener("selectionchange", drop);
  }, [holds]);
  // field: the words stand under a name of their own; else they are the text of the record, from its body and its
  // description. What is in no single field of the saved revision goes as a quote without a place
  const onBodySelection = useCallback(
    (range: ReturnType<typeof selectionRange>, ambiguous: string, field?: TextField) => {
      const pieces = field
        ? [{ field, slot: slotOf(p[field], lang), skip: 0, text: pickText(p[field], lang) }]
        : textPieces(p, lang);
      const place = range && !over ? placeOf(pieces, range) : null;
      pick(place, ambiguous || (place ? "" : (range?.quote ?? "")));
    },
    [pick, over, p, lang],
  );
  const noteEntries = useMemo<Entry[]>(() => {
    if (!session.data?.owner || !noteSource) return [];
    if (picked?.key === contextKey) return [picked.entry];
    // as much of a field as a selection by hand may hold (the service takes the same for a whole record)
    const start = (text: string) => Array.from(text).slice(0, WHOLE_RECORD).join("");
    // no quote points into a revision that does not hold it
    if (over) {
      const quote = start(whole.map((x) => x.text).join("\n\n"));
      return quote ? [{ kind: "draft", atom: uuid, passive: true, quote }] : [];
    }
    return whole.flatMap(({ field, slot, text }): Entry[] => {
      const quote = start(text);
      const place = { start: 0, end: Array.from(quote).length, quote };
      return slot
        ? [
            {
              kind: "source",
              wholeAtom: true,
              passive: true,
              title: label || undefined,
              source: { ...noteSource, field, language: slot, ...place },
            },
          ]
        : [];
    });
  }, [session.data?.owner, uuid, noteSource, picked, contextKey, whole, over, label]);
  useEffect(() => showContext(scopeKey, noteEntries), [scopeKey, noteEntries]);

  const exposure = askOwn && (
    <Exposure
      exposes={view.versions?.exposes}
      crystal={view.crystal?.name ?? ""}
      onCancel={() => setAskOwn(false)}
      onOk={() => {
        setAskOwn(false);
        void ownVersion(askOwn === "own" ? undefined : askOwn);
      }}
    />
  );

  const finishing = writing && !conflict && !together.showing;
  const pencil = t(finishing ? "edit.finish" : "edit.edit");
  return (
    <div className="recpage">
      <article
        ref={turn.ref}
        className={view.status === "superseded" ? "note note--superseded" : "note"}
        aria-labelledby="rec-title"
      >
        <div className="note__bar">
          <Crumbs view={view} />
          <StatusText status={view.status} />
          <span className="modes">
            {person && (
              <Tip text={pencil}>
                <Button
                  isIconOnly={!finishing}
                  size="sm"
                  variant="ghost"
                  aria-label={pencil}
                  aria-pressed={together.showing || conflict ? editing : undefined}
                  isDisabled={shut && !editing}
                  isPending={!!opening}
                  onHoverStart={preloadEditor}
                  onPress={() => toggle.current()}
                >
                  {finishing ? <span className="note__done">{t("edit.done")}</span> : <Icon name="pencil" />}
                </Button>
              </Tip>
            )}
            <Tip text={versionsTip(view.versions, t)}>
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                className="note__versions"
                aria-label={versionsTip(view.versions, t)}
                data-dot={view.versions?.dot || undefined}
                onPress={() => openVersions()}
              >
                <Icon name="history" />
              </Button>
            </Tip>
            <Tip text={t("record.mode_source")}>
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label={t("record.mode_source")}
                aria-pressed={mode === "source"}
                onPress={() => setMode(mode === "source" ? "human" : "source")}
              >
                <Icon name="code" />
              </Button>
            </Tip>
            <Dropdown onOpenChange={(open) => open && lookTidy()}>
              {/* the tooltip inside the menu trigger, as PillMenu does inside its select */}
              <Tip text={t("record.more")}>
                <Button isIconOnly size="sm" variant="ghost" aria-label={t("record.more")}>
                  <Icon name="more" />
                </Button>
              </Tip>
              <Dropdown.Popover>
                <Dropdown.Menu
                  disabledKeys={blocked ? ["move", "crystal", "enqueue"] : []}
                  onAction={async (key) => {
                    if (key === "enqueue") {
                      try {
                        await api.POST("/review/enqueue", { body: { ref: view.ref, reason: "audit" } });
                        setNote(t("edit.enqueued"));
                      } catch (e) {
                        setNote(errorText(e, t("region.offline")));
                      }
                    }
                    if (key === "look") {
                      try {
                        const path = { ref: view.ref };
                        // he is to look at the new text, as with the same press in the line under the title
                        await landOwnSaves(view.ref);
                        await api.POST("/records/{ref}/marks", { params: { path }, body: { kind: "again" } });
                        await qc.invalidateQueries({ queryKey: q.record(saved.ref).queryKey });
                      } catch (e) {
                        setNote(errorText(e, t("region.offline")));
                      }
                    }
                    if (key === "beside")
                      navigate({
                        to: "/new",
                        search: { about: view.about?.[0]?.ref, related: view.ref } as never,
                      });
                    if (key === "agent") setMode(mode === "agent" ? "human" : "agent");
                    if (key === "ref") copy(view.ref, t("record.copied"));
                    if (key === "md") copy(doc, t("record.copied"));
                    if (key === "move") setMoving(true);
                    if (key === "tidy") tidyText(saved);
                    if (key === "crystal") setToCrystal(true);
                    if (key === "publish") {
                      if (!team.remote || ownOfCloud) {
                        setPublishRef(ownOfCloud);
                        setPublishing(true);
                      } else if (needsExposure(view.versions?.exposes)) setAskOwn("publish");
                      else await ownVersion("publish");
                    }
                    if (key === "own-version") {
                      if (needsExposure(view.versions?.exposes)) setAskOwn("own");
                      else await ownVersion();
                    }
                    if (key === "split" || key === "group") setDerived(key);
                    if (key === "merge") setMerging(true);
                    if (key === "deviation")
                      navigate({ to: "/new", search: { kind: "deviation", was: view.ref } as never });
                  }}
                >
                  {canLook && (
                    <Dropdown.Item id="look" textValue={t("record.look_again")}>
                      <Label>{t("record.look_again")}</Label>
                    </Dropdown.Item>
                  )}
                  <Dropdown.Item id="agent" textValue={t("record.mode_agent")}>
                    <Label>{mode === "agent" ? t("record.mode_human") : t("record.mode_agent")}</Label>
                  </Dropdown.Item>
                  <Dropdown.Item id="ref" textValue={t("record.copy_ref")}>
                    <Label>{t("record.copy_ref")}</Label>
                  </Dropdown.Item>
                  <Dropdown.Item id="md" textValue={t("record.copy_md")}>
                    <Label>{t("record.copy_md")}</Label>
                  </Dropdown.Item>
                  {person && (
                    <Dropdown.Item id="move" textValue={t("folders.move_to")}>
                      <Label>{t("folders.move_to")}</Label>
                    </Dropdown.Item>
                  )}
                  {canTidy && (
                    <Dropdown.Item id="tidy" textValue={t("record.tidy")}>
                      <Label>{t("record.tidy")}</Label>
                    </Dropdown.Item>
                  )}
                  {canDeviate && (
                    <Dropdown.Item id="deviation" textValue={t("teamwork.deviation.menu")}>
                      <Label>{t("teamwork.deviation.menu")}</Label>
                    </Dropdown.Item>
                  )}
                  {canPublish && (
                    <Dropdown.Item id="publish" textValue={t("team.publish.menu")}>
                      <Label>{t("team.publish.menu")}</Label>
                    </Dropdown.Item>
                  )}
                  {canOwn && (
                    <Dropdown.Item id="own-version" textValue={t("version.menu_own")}>
                      <Label>{t("version.menu_own")}</Label>
                    </Dropdown.Item>
                  )}
                  {canCrystal && (
                    <Dropdown.Item id="crystal" textValue={t("crystals.move_menu")}>
                      <Label>{t("crystals.move_menu")}</Label>
                    </Dropdown.Item>
                  )}
                  {canMerge && (
                    <Dropdown.Item id="merge" textValue={t("merge.menu")}>
                      <Label>{t("merge.menu")}</Label>
                    </Dropdown.Item>
                  )}
                  {owner && (
                    <Dropdown.Item id="split" textValue={t("derived.menu_split")}>
                      <Label>{t("derived.menu_split")}</Label>
                    </Dropdown.Item>
                  )}
                  {owner && (
                    <Dropdown.Item id="group" textValue={t("derived.menu_group")}>
                      <Label>{t("derived.menu_group")}</Label>
                    </Dropdown.Item>
                  )}
                  {!own && !team.read && (
                    <Dropdown.Item id="enqueue" textValue={t("edit.enqueue")}>
                      <Label>{t("edit.enqueue")}</Label>
                    </Dropdown.Item>
                  )}
                  {!own && !team.read && (
                    <Dropdown.Item id="beside" textValue={t("edit.beside")}>
                      <Label>{t("edit.beside")}</Label>
                    </Dropdown.Item>
                  )}
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          </span>
        </div>
        <span role="status" aria-live="polite" className={note ? "note__status" : "sr-only"}>
          {note || message}
        </span>
        <VersionBar
          view={view}
          team={team}
          onEdit={() => void openEditor()}
          onVersions={openVersions}
          live={
            <>
              {/* first in the strip: what is not written yet. The open editor has the same line above its text */}
              {SHOWN && !editing && <UnsavedBar together={together} />}
              {(editing ? waiting.waits === "full" : !(SHOWN && together.unsaved)) && (
                <SessionLine
                  typed={waiting}
                  recordRef={saved.ref}
                  onOpen={() => void openEditor()}
                  onOwn={writer && !serverPage ? takeOwnText : undefined}
                  onGo={editing ? () => toggle.current() : undefined}
                />
              )}
              <LiveStrip
                crystal={liveCrystal}
                record={view.ref}
                editing={editing}
                onTogether={(SHOWN && tpl?.body !== "none" && together.join) || undefined}
                onOwn={
                  person && canOwn && !serverPage
                    ? () => (needsExposure(view.versions?.exposes) ? setAskOwn("own") : void ownVersion())
                    : undefined
                }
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
          }
        />
        {/* under the header, where the menu was pressed: the question comes before anything is written */}
        {(typeof askOwn === "string" || !editing) && exposure}

        {editing && templates.data ? (
          <>
            {!own && (
              <p className="muted note__foreign">{t("edit.foreign", { who: creditName(view.credit, t) })}</p>
            )}
            {conflict ? (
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
                  // from the record, not from this computer: it lies in «Черновики» for its seven days
                  setAside(editKey, draftMark(editKey), "removed");
                  closeEditor();
                }}
              />
            ) : (
              <RecordEditor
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
                onBodySelection={(value, from, to, anew) => {
                  const range = selectionRange(value, from, to);
                  // the text field holds the whole text; one with a description of its own, the body alone
                  const stored = ownDescription(p) ? { ...p, description: null } : p;
                  const same = value === wholeText(stored, lang);
                  const place = range && same ? placeOf(wholePieces(stored, lang), range) : null;
                  pick(place, place ? "" : (range?.quote ?? ""), anew);
                }}
                recordId={view.ref}
                // the fields the form does not show come from the revision the text began from, as its tags do
                base={(from?.payload ?? saved.payload) as never}
                draftKey={editKey}
                session={{
                  of: typist(),
                  start: from ?? undefined,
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
                        make: (text) =>
                          needsExposure(view.versions?.exposes)
                            ? setAskOwn({ text })
                            : void ownVersion({ text }),
                        busy: owning,
                        note:
                          typeof askOwn === "object"
                            ? exposure
                            : ownFailed && (
                                <span className="fielderr" role="alert">
                                  {ownFailed}
                                </span>
                              ),
                      }
                    : undefined
                }
                waits={saveWaits}
                issues={faults}
                refused={!!draft?.session?.why}
                onQueued={closeEditor}
                onCancel={closeEditor}
              />
            )}
          </>
        ) : (
          <>
            <MergedBar merge={view.merge} person={person} recordRef={view.ref} />
            <DistinctMarks marks={view.distinct} person={person} />
            <SupersededBar view={view} />
            <h1 id="rec-title" className="title" tabIndex={-1}>
              {label}
            </h1>
            <TitleProposal recordRef={view.ref} />
            {mode === "human" && person && noted.current && (
              <Suspense fallback={null}>
                <CatalystNotes view={saved} onSaid={setNote} />
              </Suspense>
            )}
            {pending && (
              <p className="pending">
                <Icon name="clock" />
                {t("record.pending", {
                  what:
                    (pending.details as { note?: string } | null)?.note ??
                    t(`record.reason.${pending.reason}`),
                })}
              </p>
            )}

            {mode === "source" ? (
              <Suspense fallback={<RegionState state="loading" />}>
                <SourceView doc={doc} label={t("record.source_view")} />
              </Suspense>
            ) : mode === "agent" ? (
              // what a program gets: the stored record
              <AgentView view={saved} />
            ) : (
              <>
                <Properties view={view} kindLabel={kindLabel(vocab.data, kind, lang)} />
                {main && kind === "parameter" && <p className="bigvalue">{valueLine(main, lang)}</p>}
                <RecordContent content={p.content as Content | undefined} />
                <RecordParts view={view} />
                {body ? (
                  <RecordText
                    payload={p}
                    target={target}
                    onSelection={onBodySelection}
                    pictures={{
                      id: view.ref,
                      own: true,
                      stored: over ? saved.payload : undefined,
                      pasted: waiting.draft?.pasted,
                    }}
                  />
                ) : (
                  !summary && !wholeText(p, lang) && <p className="muted">{t("record.no_body")}</p>
                )}
                <PropertyView recordRef={view.ref} crystal={view.crystal?.id} />
                {/* a document with a text of its own: the note, and its bibliography under the text */}
                {kind === "document" && ownService(session.data) && (
                  <Suspense fallback={null}>
                    <CardPage view={saved} inNote onEditing={onCardForm} />
                  </Suspense>
                )}
                <div className="widgets">
                  <SourcesWidget sources={view.sources} active={active} onActive={setActive} />
                  <AttachmentsWidget
                    files={view.attachments ?? []}
                    onAttach={
                      session.data?.owner
                        ? (file) =>
                            launchContext(scopeKey, [
                              ...noteEntries,
                              {
                                kind: "document",
                                object: file.object.replace(/^obj:/, ""),
                                version: file.object_version,
                                name: file.label,
                              },
                            ])
                        : undefined
                    }
                  />
                  <LinksWidget recordRef={view.ref} />
                  <MentionsWidget recordRef={view.ref} />
                  <KindWidget recordRef={view.ref} blocked={blocked} />
                  <DerivedWidget recordRef={view.ref} dialog={derived} onDialog={setDerived} />
                  {(view.status === "superseded" || kind === "deviation") && <ReplacementChain view={view} />}
                  <Link
                    className="widget__row"
                    to="/atom/$ref"
                    params={{ ref: view.ref }}
                    search={{ view: "versions" } as never}
                  >
                    <Icon name="history" />
                    <span>{t("version.open")}</span>
                    <span className="count">{view.revision}</span>
                  </Link>
                  <SimilarWidget recordRef={view.ref} />
                </div>
              </>
            )}
          </>
        )}

        <MoveDialog
          recordRef={view.ref}
          current={view.folder ?? null}
          open={moving}
          onClose={() => setMoving(false)}
          crystal={team.remote && team.remote.role !== "admin" ? view.crystal?.id : undefined}
        />
        {merging && (
          <Suspense fallback={null}>
            <MergeDialog
              current={{ ref: view.ref, label: label || view.ref }}
              kind={kind}
              crystal={view.crystal?.id}
              onClose={() => setMerging(false)}
              onMerged={(done) => {
                if (done.survivor !== view.ref) navigate(recordPath(done.survivor));
              }}
            />
          </Suspense>
        )}
        <Suspense fallback={null}>
          {publishing && (
            <PublishDialog
              refs={[publishRef ?? view.ref]}
              label={pickText(p.label, lang) || view.ref}
              held={held}
              onClose={() => {
                setPublishing(false);
                setPublishRef(null);
              }}
              onDone={setNote}
            />
          )}
        </Suspense>
        {toCrystal && (
          <MoveCrystalDialog
            records={[view]}
            count={1}
            refs={[view.ref]}
            onClose={() => setToCrystal(false)}
          />
        )}
        <footer className="foot">
          <span>
            <CreditAuthor credit={view.credit} /> <AuthorCheck check={view.check} /> ·{" "}
            {formatDate(view.recorded_at, lang)}
          </span>
          <span>{t("record.foot", { revision: view.revision })}</span>
          <span className="spacer" />
          <code className="ref">{view.ref}</code>
        </footer>
      </article>
      <SidePanel
        recordRef={view.ref}
        revision={view.revision_id}
        sources={view.sources}
        basis={p.basis}
        active={active}
        onActive={setActive}
      />
    </div>
  );
}

/** Экран записи как заметки (разд. 5.4): путь, свойства, тело, источники, связи; справа — источник с цитатой. */
export function RecordPage({
  recordRef,
  view = "human",
  revision,
  at,
  step,
  base,
}: {
  recordRef: string;
  view?: RecordMode;
  revision?: number;
  /** The chosen dot of the screen «Версии». */
  at?: string;
  step?: "merge";
  /** The merge opened from the send window compares from the taken text. */
  base?: "taken";
}) {
  const { t } = useTranslation();
  // the screen «Версии» replaces the history fold and the bare page of an old revision: ?revision=n opens that dot
  const versions = view === "versions" || !!revision;
  const rec = useQuery({ ...q.record(recordRef), enabled: !versions });
  const session = useQuery(q.session());
  // the lone card screen stays while its form is open, whatever the record gets meanwhile (cards-zotero-0)
  const [cardEditing, setCardEditing] = useState<string | null>(null);
  const [cardOpen, setCardOpen] = useState<string | null>(null);
  const who = session.data;
  // a text typed over the record, which the card screen would not show, keeps the note
  const waits = useWaiting(who && !versions ? editKeyOf(recordRef, authorOf(who) || null) : null);
  if (versions)
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        {/* another record is another screen: nothing of the previous one stays (the revision is not in the key:
            the first click on a dot drops ?revision from the address) */}
        <VersionsView key={recordRef} recordRef={recordRef} at={at} atN={revision} step={step} base={base} />
      </Suspense>
    );
  if (rec.isPending || session.isPending) return <RegionState state="loading" />;
  const record = rec.data;
  if (!record || (rec.isError && gone(rec.error))) {
    return (
      <RegionState
        state="error"
        message={errorText(rec.error, t("region.offline"))}
        retry={() => rec.refetch()}
      />
    );
  }
  // the addresses of cards are the person's own: a server page and a shared service show the record as a note
  const alone = (!waits && cardOnly(record, cardOpen === record.ref)) || cardEditing === record.ref;
  if (view === "human" && alone && ownService(session.data)) {
    if (cardOpen !== record.ref) setCardOpen(record.ref);
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        <CardPage key={record.ref} view={record} onEditing={(on) => setCardEditing(on ? record.ref : null)} />
      </Suspense>
    );
  }
  return <Note key={record.ref} view={record} mode={view} />;
}
