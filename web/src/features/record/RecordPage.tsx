import { Button, Dropdown, Label } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { creditName, formatDate } from "../../ui/format";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { type Lang, langOf, pickText, slotOf } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { StatusText } from "../../ui/StatusText";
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
import { readRecord } from "../write/afterOwnSaves";
import { draftKey, draftMark, dropDraft, loadDraft, saveDraft } from "../write/drafts";
import { MoveDialog } from "../write/MoveDialog";
import {
  type Draft,
  type FieldIssues,
  fromPayload,
  saysNothingNew,
  type Template,
  toProposal,
  typedSlots,
  upgraded,
} from "../write/proposal";
import { type CaughtUp, RecordEditor } from "../write/RecordEditor";
import { namesThing } from "../write/SameNameHint";
import { landing, landSaves, usePending } from "../write/submitQueue";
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
import { SidePanel } from "./SidePanel";
import { TitleProposal } from "./TitleProposal";
import { versionsTip } from "./versionsTip";
import { AttachmentsWidget, LinksWidget, SimilarWidget, SourcesWidget } from "./Widgets";
import "./record.css";
import { AuthorCheck, CreditAuthor } from "../../ui/Author";
import { Exposure, needsExposure } from "../versions/Exposure";

const SourceView = lazy(() => import("./SourceView"));
const MergeDialog = lazy(() => import("./MergeDialog"));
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

/** The parts a merge takes from the draft alone (amemo/versions/merge.py, the rule own): a change another person made
 * there is not joined by itself. */
const unjoined = (payload: object): string => {
  const p = payload as Record<string, unknown> & { scope?: { visibility?: unknown } };
  return JSON.stringify([p.key, p.provenance, p.confidence, p.scope?.visibility]);
};

/** How long «Записать» waits for the text another wrote meanwhile; after it the text goes as it is. */
const CATCH_UP_MS = 5000;
/** How long the pencil waits for the answer to one's own save and for the record read after it. */
export const OPEN_MS = 15_000;

/** What comes first: the end of the work, or `late` when the time is over. */
async function within<T, L>(work: Promise<T>, ms: number, late: L): Promise<T | L> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<L>((done) => {
    timer = setTimeout(() => done(late), ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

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

/** Ссылки [[подписей]] текста по точному названию записи или объекта: подпись (в нижнем регистре) → ref. Один
 * запрос на текст (подсказки службы по каждой подписи), без useQueries — он тяжёлый для основного куска. */
function useWikiRefs(body: string): Record<string, string> {
  const qc = useQueryClient();
  const labels = useMemo(
    () => [
      ...new Set([...body.matchAll(/\[\[([^\]\n|]+)/g)].map((m) => (m[1] ?? "").trim()).filter(Boolean)),
    ],
    [body],
  );
  const found = useQuery({
    queryKey: ["wiki-refs", labels],
    enabled: labels.length > 0,
    staleTime: 15_000,
    queryFn: async () => {
      const out: Record<string, string> = {};
      for (const l of labels) {
        const key = l.toLowerCase();
        const items = (await qc.fetchQuery(q.pick("atom", l)).catch(() => ({ items: [] }))).items ?? [];
        const hit = items.find((h) => (h.label ?? "").trim().toLowerCase() === key);
        if (hit) out[key] = hit.ref;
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
  // правка в окне отмены уже видна на странице: иначе 6 с показывалась прежняя версия, и казалось, что
  // «Записать» не сработало
  const queue = usePending();
  const uuid = saved.ref.replace(/^(atm|ent):/, "");
  const queued = queue
    .flatMap((x) => x.body.proposals)
    .find((pr) => pr.record_id === uuid && pr.target === saved.target);
  const view = queued ? { ...saved, payload: queued.payload as View["payload"] } : saved;
  const p = view.payload as unknown as Payload;
  const vocab = useQuery(q.vocab("kind", view.crystal?.id));
  const links = useQuery(q.links(view.ref));
  const knownLabels = (l: typeof links.data): Record<string, string> =>
    Object.fromEntries([
      ...(l ?? []).map((x) => [x.other.ref, x.other.label]),
      ...(view.about ?? []).map((a) => [a.ref, a.label]),
    ]);
  const [active, setActive] = useState(0);
  const session = useQuery(q.session());
  // человек правит любую запись: правка — новая ревизия от его имени, история остаётся; правка записи
  // модели статус не меняет (подтверждают проверкой)
  // a team crystal: a reader writes nothing; without the server, a record the server knows does not change
  const team = useRecordTeam(saved.ref, saved.crystal?.id);
  const person = !!session.data?.can_write && session.data.agent.startsWith("person:") && !team.read;
  const blocked = !!team.change;
  const own = person && session.data?.agent === (view.credit ? view.credit.writer : view.agent);
  // «Своя версия» leads here with the editor open, and a line about what the record is
  const [arrival] = useState(() => takeOwn(saved.ref));
  const [editing, setEditing] = useState(!!arrival);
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
        // everything typed here is in the own record: neither copy of it is offered again
        together.dropCopy();
        dropDraft(editKey);
      }
      navigate({ to: "/atom/$ref", params: { ref: made.ref } });
    } catch (e) {
      const why = errorText(e, t("region.offline"));
      if (shared) setOwnFailed(why);
      else setNote(why);
    } finally {
      setOwning(false);
    }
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
  // no issues: a draft that comes back from a merge, not from a refused save
  const [rejected, setRejected] = useState<{
    draft: Draft;
    issues: FieldIssues | null;
  } | null>(null);
  // the form of the card is open under the note: the editor would close it with what is typed there. The text of a
  // refused save waits until it is closed
  const cardForm = useRef(false);
  const refusedText = useRef(false);
  refusedText.current = !!rejected && !editing;
  const onCardForm = useCallback((open: boolean) => {
    cardForm.current = open;
    if (open || !refusedText.current) return;
    setNote("");
    setEditing(true);
  }, []);
  useEffect(() => {
    if (editing || mode !== "human") cardForm.current = false;
  }, [editing, mode]);
  const templates = useQuery({
    ...q.templates("atom", view.crystal?.id),
    enabled: person,
  });
  const kindCode = String((view.payload as { kind?: string }).kind ?? "");
  const tpl = templates.data?.find((x) => x.code === kindCode);
  // a draft may have another kind than the stored text: its fields are those of its own form
  const formOf = (code: string) => templates.data?.find((x) => x.code === code) ?? tpl;
  const editKey = draftKey("edit", view.ref);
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
  type From = { id: string; n: number; payload: Record<string, unknown>; slot: string };
  const [from, setFrom] = useState<From | null>(null);
  const slotIn = (payload: View["payload"]) =>
    slotOf(oneText(payload as unknown as Payload).body, lang) ?? langOf(lang);
  const fromOf = (v: View, payload = v.payload): From => ({
    id: v.revision_id ?? "",
    n: v.revision,
    payload: payload as Record<string, unknown>,
    slot: typedDraft()?.slots?.body ?? slotIn(payload),
  });
  const startRev = from?.n ?? null;
  const [mergeNow, setMergeNow] = useState(false);
  const [editorGen, setEditorGen] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the revision when the editor opened, not every later one
  useEffect(() => {
    setFrom(editing ? fromOf(saved, view.payload) : null);
    setMergeNow(false);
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
  const readNow = () => readRecord(qc, view.ref);
  /** The draft of another revision than this one: the editor would open with a comparison. */
  const oldDraft = (now: number) => {
    const left = rejected ? null : loadDraft(editKey);
    return left?.revision && left.revision !== now ? { ...left, revision: left.revision } : null;
  };
  /** The window was closed before the answer to «Записать», or others wrote the shared text since: the record says all
   * the draft does, and there is nothing to compare. Any doubt (no answer, a link not there): the draft stays. */
  const dropSaid = async (now: View) => {
    const mark = draftMark(editKey);
    const left = oldDraft(now.revision);
    const form = templates.data?.find((x) => x.code === left?.kind);
    if (!left || !form) return;
    const ask = { retry: false, networkMode: "always" } as const;
    const compare = async () => {
      const [was, known] = await Promise.all([
        qc.fetchQuery({ ...q.recordAt(view.ref, left.revision), ...ask }),
        qc.fetchQuery({ ...q.links(view.ref), ...ask }),
      ]);
      // a record named in «О чём» gets no link of its own
      const linked = (ref: string, rel?: string) =>
        known.some((l) => l.direction === "out" && l.other.ref === ref && (!rel || l.rel === rel)) ||
        (!rel && !!now.about?.some((a) => a.ref === ref));
      return saysNothingNew(left, form, was.payload as never, now.payload as never, linked);
    };
    if (
      await within(
        compare().catch(() => false),
        CATCH_UP_MS,
        false,
      )
    )
      dropDraft(editKey, mark);
  };
  const openEditor = async () => {
    pressed.current += 1;
    const mine = pressed.current;
    // a save already answered counts until the record is read again: the screen still shows the text before it
    if (!landing(uuid) && !qc.getQueryState(q.record(view.ref).queryKey)?.isInvalidated) {
      if (oldDraft(saved.revision)) {
        setOpening({ n: null });
        await dropSaid(saved);
        if (pressed.current !== mine) return;
        setOpening(null);
      }
      return setEditing(true);
    }
    setNote("");
    setOpening({ n: null });
    const land = async () => {
      const { kept } = await landSaves(uuid);
      // refused: the editor is open again with its text, and nothing is read under it
      if (pressed.current !== mine) return null;
      const now = await readNow().catch(() => null);
      if (now) await dropSaid(now);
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
  }, [opening, saved.revision]);
  const saveWaits = useRef<(() => boolean) | null>(null);
  const toggle = useRef(() => {});
  toggle.current = () => {
    if (!editing && !opening) void openEditor();
    // «Записать» was pressed and its answer is on the way: the text goes out, and nothing new is begun beside it
    else if (!saveWaits.current?.()) closeEditor();
  };
  // «Вместе»: in the open editor of a person, on a server that offers it; the first text goes out on «Вместе». In
  // reading: a shared text left on this computer, and «Вместе» as the pencil and the question in one press
  const bodySlot = from?.slot ?? slotIn(view.payload);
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
      const payload = oneText((from?.payload ?? view.payload) as Record<string, unknown>);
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
        ...fromPayload((from?.payload ?? view.payload) as never, tpl, view.target),
        revision: from?.n ?? view.revision,
      };
      const next = { ...left, body };
      if (JSON.stringify(next) === JSON.stringify(opened)) dropDraft(editKey);
      else saveDraft(editKey, next);
    },
    service: !serverPage,
    reading:
      !editing && session.data?.agent.startsWith("person:")
        ? (view.payload as Record<string, unknown>)
        : undefined,
    onOpen: person && !blocked ? () => void openEditor() : undefined,
  });
  const changedMeanwhile = editing && startRev !== null && saved.revision !== startRev;
  // a save refused for a stale revision opens the editor again, and that resets mergeNow before the record is read
  // again: the refusal itself asks for the comparison
  const conflict =
    draft && draft.revision !== saved.revision && (!changedMeanwhile || mergeNow || rejected?.issues?.stale)
      ? draft
      : null;
  // «Записать» over a revision another wrote meanwhile (spec «Правка по-старому рядом»): three texts are joined, and
  // without a disputed place the result goes out in the same press, over exactly the revision it was joined with. A
  // disputed place opens the comparison. Any doubt (no answer, the record moved again): the text goes as it is, and
  // the check of its revision decides, so nothing another person wrote is ever replaced
  type Joined = { go: CaughtUp } | { ask: Draft };
  const join = async (payload: Record<string, unknown>, typed: Draft, start: From): Promise<Joined> => {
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
    if (!from?.id || typed.revision !== from.n) return {};
    const mine = pressed.current;
    const asIs: Joined = { go: {} };
    const found = await within(
      join(payload, typed, from).catch(() => asIs),
      CATCH_UP_MS,
      asIs,
    );
    if ("go" in found) return found.go;
    if (pressed.current !== mine) return null; // left meanwhile: no comparison over what is on the screen now
    setRejected({ draft: found.ask, issues: null });
    setMergeNow(true);
    return null;
  };
  useEffect(() => {
    if (!person) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.code === "KeyE") {
        e.preventDefault();
        if (!blocked) toggle.current();
      }
    };
    // захват: Ctrl+E переключает чтение и правку и тогда, когда фокус в тексте редактора
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [person, blocked]);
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

  // [[подпись]] ведёт на запись: из связей и «О чём», иначе — запись или объект с тем же названием в базе (как в
  // Obsidian); не нашлось — поиск
  const wiki = useWikiRefs(wholeText(p, lang));
  const target = useCallback(
    (l: string): WikiTarget => {
      const key = l.trim().toLowerCase();
      const hit =
        links.data?.find((x) => x.other.label.trim().toLowerCase() === key)?.other.ref ??
        view.about?.find((a) => a.label.trim().toLowerCase() === key)?.ref ??
        wiki[key];
      return hit ? recordPath(hit) : { to: "/search", search: { q: l } };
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
    (place: TextPlace | null, unsaved: string) => {
      const entry: Entry | null = unsaved
        ? { kind: "draft", quote: unsaved }
        : place && noteSource
          ? {
              kind: "source",
              source: { ...noteSource, ...place },
              title: label || undefined,
            }
          : null;
      setPicked(entry ? { key: contextKey, entry } : null);
    },
    [contextKey, noteSource, label],
  );
  // field: the words stand under a name of their own; else they are the text of the record, from its body and its
  // description. What is in no single field of the saved revision goes as a quote without a place
  const onBodySelection = useCallback(
    (range: ReturnType<typeof selectionRange>, ambiguous: string, field?: TextField) => {
      const pieces = field
        ? [{ field, slot: slotOf(p[field], lang), skip: 0, text: pickText(p[field], lang) }]
        : textPieces(p, lang);
      const place = range && !queued ? placeOf(pieces, range) : null;
      pick(place, ambiguous || (place ? "" : (range?.quote ?? "")));
    },
    [pick, queued, p, lang],
  );
  const noteEntries = useMemo<Entry[]>(() => {
    if (!session.data?.owner || !noteSource) return [];
    if (picked?.key === contextKey) return [picked.entry];
    // as much of a field as a selection by hand may hold (the service takes the same for a whole record)
    const start = (text: string) => Array.from(text).slice(0, WHOLE_RECORD).join("");
    if (queued) {
      const quote = start(whole.map((x) => x.text).join("\n\n"));
      return quote ? [{ kind: "draft", quote }] : [];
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
  }, [session.data?.owner, noteSource, picked, contextKey, whole, queued, label]);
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

  return (
    <div className="recpage">
      <article
        className={view.status === "superseded" ? "note note--superseded" : "note"}
        aria-labelledby="rec-title"
      >
        <div className="note__bar">
          <Crumbs view={view} />
          <StatusText status={view.status} />
          <span className="modes">
            {person && (
              <Tip text={t("edit.edit")}>
                <Button
                  isIconOnly
                  size="sm"
                  variant="ghost"
                  aria-label={t("edit.edit")}
                  aria-pressed={editing}
                  isDisabled={blocked && !editing}
                  isPending={!!opening}
                  onPress={() => toggle.current()}
                >
                  <Icon name="pencil" />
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
          label={pickText(p.label, lang) || view.ref}
          team={team}
          onEdit={() => void openEditor()}
          onVersions={openVersions}
          live={
            <>
              {/* first in the strip: what is not written yet. The open editor has the same line above its text */}
              {SHOWN && !editing && <UnsavedBar together={together} />}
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
                <ChangedLine name={creditName(view.credit, t)} onMerge={() => setMergeNow(true)} />
              )}
            </>
          }
        />
        {/* under the header, where the menu was pressed: the question comes before anything is written */}
        {typeof askOwn === "string" && exposure}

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
                  const current = merged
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
            ) : (
              <RecordEditor
                crystal={view.crystal?.id}
                // not the revision: a save of another meanwhile does not close the editor («Сейчас»)
                key={`${view.ref}-${editorGen}`}
                initial={
                  draft ?? {
                    ...fromPayload(view.payload as never, tpl, view.target),
                    revision: view.revision,
                  }
                }
                // «About» and the linked records: a [[label]] of a later edit keeps the record it links to now
                labels={knownLabels(links.data)}
                // the links may answer after the editor opened (an edit address, a restored draft): saving waits
                waitLabels={async () => knownLabels(await qc.ensureQueryData(q.links(view.ref)))}
                onBodySelection={(value, from, to) => {
                  const range = selectionRange(value, from, to);
                  // the text field holds the whole text; one with a description of its own, the body alone
                  const stored = ownDescription(p) ? { ...p, description: null } : p;
                  const same = !queued && value === wholeText(stored, lang);
                  const place = range && same ? placeOf(wholePieces(stored, lang), range) : null;
                  pick(place, place ? "" : (range?.quote ?? ""));
                }}
                recordId={view.ref}
                // the fields the form does not show come from the revision the text began from, as its tags do
                base={(from?.payload ?? view.payload) as never}
                draftKey={editKey}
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
                  if (cardForm.current) setNote(t("live.not_saved"));
                  else setEditing(true);
                }}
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
              <AgentView view={view} />
            ) : (
              <>
                <Properties view={view} kindLabel={kindLabel(vocab.data, kind, lang)} />
                {main && kind === "parameter" && <p className="bigvalue">{valueLine(main, lang)}</p>}
                <RecordContent content={p.content as Content | undefined} />
                <RecordParts view={view} />
                {body ? (
                  <RecordText payload={p} target={target} onSelection={onBodySelection} />
                ) : (
                  !summary && !wholeText(p, lang) && <p className="muted">{t("record.no_body")}</p>
                )}
                <PropertyView recordRef={view.ref} />
                {/* a document with a text of its own: the note, and its bibliography under the text */}
                {kind === "document" && ownService(session.data) && (
                  <Suspense fallback={null}>
                    <CardPage view={view} inNote onEditing={onCardForm} />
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
            records={[{ ref: view.ref, label: pickText(p.label, lang) || view.ref, crystal: view.crystal }]}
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
  const alone = cardOnly(record, cardOpen === record.ref) || cardEditing === record.ref;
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
