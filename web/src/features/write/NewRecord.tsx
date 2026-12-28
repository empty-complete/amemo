import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useCanGoBack, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { newNoteFolder } from "../../app/shell/folderTree";
import { inApp } from "../../app/shell/WindowControls";
import { usePagePlace } from "../../app/tabs/memory";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { type LangString, useText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { StepMenu } from "../../ui/StepMenu";
import { useOnline } from "../../ui/useOnline";
import { useCrystal } from "../crystals/choice";
import { offlineSaid } from "../live/said";
import { Beside, useBeside } from "../record/Beside";
import { copyText } from "../record/copyText";
import { Frame } from "../record/Frame";
import { useRoom } from "../record/room";
import { useTextSaid, useTextWords } from "../record/SessionLine";
import { SourcePage } from "../record/SourcePage";
import { sourceName } from "../record/Sources";
import { StateLine } from "../record/StateLine";
import { Tools } from "../record/Tools";
import { TypedText } from "../record/TypedText";
import { textRows } from "../record/textRows";
import { useTurn } from "../record/turn";
import { useFresh } from "../record/typed";
import { firstSaid, type Stood, stoodOf } from "../record/useWritingSaid";
import { recordPath } from "../records/RecordLinks";
import { usePlaceAbout } from "../team-work/allowed";
import { isFile, toDeviation } from "../team-work/deviation";
import {
  authorOf,
  draftKey,
  draftMark,
  draftsBeside,
  draftText,
  dropDraft,
  hasText,
  holdSignIn,
  loadDraft,
  newDraftId,
  onTexts,
  ownDraftKey,
  saveDraft,
  saveTextFile,
  untouched,
  withStart,
} from "./drafts";
import { HAND } from "./hands";
import { landText, leadTo, showPage } from "./land";
import { backToAsking } from "./openText";
import { emptyDraft } from "./proposal";
import { type EditorSession, type Ending, RecordEditor } from "./RecordEditor";
import { rest, rouse } from "./rest";
import { asideOf, asRead, sessionLine, setAside, takeUp } from "./session";
import { say, takeBack, wayOf } from "./submitQueue";
import "../record/record.css";

type View = components["schemas"]["RecordView"];

const DeviationForm = lazy(() =>
  import("../team-work/DeviationForm").then((m) => ({ default: m.DeviationForm })),
);

/** The text is read, not typed: it is on its way, waits for a press, or is a record by now. */
const READ: ReadonlySet<string> = new Set(["ended", "held", "written"]);
const stageOf = (key: string) => loadDraft(key)?.session?.state ?? "";
/** What is said of a text before its editor opens, and stands on in it. */
function stoodAt(key: string): Stood | null {
  const draft = loadDraft(key);
  const state = draft?.session?.state;
  return stoodOf(state === "refused" || state === "held" ? state : null, draft);
}

/** Куда ляжет запись, серой строкой под названием: кристалл и папка. */
function NewPlace({
  folder,
  crystal,
  place,
}: {
  folder: string;
  crystal: string | null;
  /** Кристалл, куда ляжет запись; один на всю базу не называется. */
  place?: string;
}) {
  const { t } = useTranslation();
  const parts = folder ? folder.split("/") : [];
  return (
    <nav className="meta__part meta__place" aria-label={t("edit.new_where")}>
      {place && (
        <>
          <CrystalLabel name={place} />
          <span aria-hidden="true"> / </span>
        </>
      )}
      {parts.length ? (
        parts.map((name, i) => (
          <span key={parts.slice(0, i + 1).join("/")}>
            {i > 0 && <span aria-hidden="true"> / </span>}
            <Link
              to="/records"
              search={{ folder: parts.slice(0, i + 1).join("/"), crystal: crystal ?? undefined } as never}
            >
              {name}
            </Link>
          </span>
        ))
      ) : (
        <span>{t("folders.unfiled")}</span>
      )}
    </nav>
  );
}

/** Reading and writing follow each other by the state of the text. */
const nothing = () => {};

/** /new — тот же экран записи, открытый в правке: «О чём» из места, вид — из адреса или заметка (разд. 5.9). */
export function NewRecord({
  about: subject,
  kind,
  related: linkTarget,
  issue,
  folder,
  was,
  answers,
  draft: ownId,
}: {
  about?: string;
  kind?: string;
  related?: string;
  issue?: string;
  /** Папка из меню дерева: путь или «-» — корень. */
  folder?: string;
  /** Отклонение: что было (страница записи, «Записать отклонение»). */
  was?: string;
  /** Вопрос, на который отвечает новое решение. */
  answers?: string;
  /** Черновик со своим ключом: у каждой новой записи он свой. */
  draft?: string;
}) {
  const { t, i18n } = useTranslation();
  const { text } = useText();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const fromMap = useLocation({ select: (location) => location.state.fromMapCard });
  const canGoBack = useCanGoBack();
  // «о чём» — любая запись: объект — атом предустановленного вида (objects-as-atoms)
  const about = subject;
  const related = linkTarget;
  // the record this one is begun at: a question to answer, what a deviation departs from, a record to write beside, the
  // one it is about
  const from = answers ?? was ?? related ?? about;
  const plain = draftKey("new", from ?? null);
  // обычный черновик места пуст — берём отложенный рядом с ним: больше его нигде не видно
  const own = useMemo(
    () => ownId ?? (hasText(loadDraft(plain)) ? undefined : draftsBeside(plain)[0]?.id),
    [ownId, plain],
  );
  const key = own ? ownDraftKey(own) : plain;
  // drawn anew when the text begins, ends or comes back, not with each letter
  const stage = useSyncExternalStore(
    onTexts,
    () => stageOf(key),
    () => "",
  );
  const reads = READ.has(stage);
  const beside = useBeside<View["sources"][number]>();
  const session = useQuery(q.session());
  const aboutRec = useQuery({ ...q.record(about ?? ""), enabled: !!about });
  // a node of the map may still wait to be written («@…»), and a deviation departs from a file too
  const stored = !!from && /^(atm|ent):/.test(from);
  const begun = useQuery({ ...q.record(from ?? ""), enabled: stored });
  const { writeId, inbox, main, crystals } = useCrystal();
  // the new record goes into the crystal of that one; an answer always (its link stays inside one crystal). The kind
  // it opens with decides, not one chosen later: the crystal in the crumbs does not change under the text
  const opens = useMemo(() => kind ?? loadDraft(key)?.kind ?? "note", [kind, key]);
  const place = usePlaceAbout(begun.data?.crystal?.id);
  // begun from a field of another text: it goes into the crystal of that one, whatever the address says
  const wanted = useMemo(() => loadDraft(key)?.wanted, [key]);
  const writeTo = wanted?.crystal ?? (answers ? begun.data?.crystal?.id : place(opens)?.id);
  // a text that is read goes where it was typed for, whatever crystal is chosen by now
  const goes = reads ? loadDraft(key)?.session : undefined;
  const crystal = goes ? (goes.crystal ?? inbox?.id) : writeTo || writeId || inbox?.id;
  const waiting = useFresh(key, crystal ?? null, !reads);
  // the editor stays while the forms of the crystal, known a moment later, are asked
  const templates = useQuery({ ...q.templates("atom", crystal), placeholderData: keepPreviousData });

  const ending = useRef<((how: Ending) => boolean) | null>(null);
  const stays = useRef(false);
  const rests = useRef(false);
  const step = usePagePlace().__TSR_key;
  useEffect(() => {
    rests.current = false;
    // the tab goes behind another one: the text rests, and its form is there again with the tab
    return () => {
      rests.current = !READ.has(stageOf(key)) && rest(step, key);
    };
  }, [step, key]);
  useEffect(() => showPage(key, {}), [key]);
  useEffect(() => {
    if (reads) return;
    takeUp(key);
    rouse(key);
  }, [reads, key]);
  // a lost sign-in does not cover a text that waits here (SignIn)
  useEffect(() => holdSignIn(() => ["ended", "held"].includes(stageOf(key))), [key]);

  const back = () => {
    if (wanted && inApp) return backToAsking(key);
    if (fromMap && canGoBack) return router.history.back();
    if (was && isFile(was)) return void navigate({ to: "/object/$id", params: { id: was.slice(4) } });
    const ref = answers ?? was ?? about ?? related;
    return void navigate(ref ? recordPath(ref) : { to: "/" });
  };
  const goBack = useRef(back);
  goBack.current = back;
  useEffect(() => {
    if (stage !== "written") return;
    const made = loadDraft(key)?.session?.made;
    if (!made) {
      dropDraft(key);
      return goBack.current();
    }
    let here = true;
    const go = async () => {
      // read first: the page of the record comes in the place of this one without a word between them
      await qc.prefetchQuery(q.record(made));
      if (!here) return;
      const focused = !!document.activeElement?.closest(".rec__tools");
      await navigate({ ...recordPath(made), replace: true });
      dropDraft(key);
      if (!focused) return;
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".rec__tools button")?.focus());
    };
    void go();
    return () => {
      here = false;
    };
  }, [stage, key, qc, navigate]);

  /** The pencil: the text goes on where it was sent from. What went out without an answer may be a record by now. */
  const write = () => {
    const left = loadDraft(key);
    if (!left?.session || left.session.sent || left.session.state === "written") return;
    if (wayOf(key) && !takeBack(key)) return;
    saveDraft(key, { ...left, session: { ...left.session, state: "typing", hand: HAND, silent: undefined } });
  };
  /** The access to the crystal is over: the text becomes a record of one's own. */
  const takeHome = () => {
    // where one may write no more the end of the writing leaves the text here
    if (!reads) ending.current?.("press");
    const left = loadDraft(key);
    if (!left?.session) return;
    const home = { crystal: main?.id ?? null, state: "ended", hand: HAND } as const;
    saveDraft(key, { ...left, session: { ...left.session, ...home } });
    const toast = main ? t("session.own_done", { crystal: main.name }) : undefined;
    // an «Исходник» that cannot be read goes into no record: it waits in «Черновики»
    const aside = asRead(left) ? null : asideOf(key, newDraftId());
    if (aside) saveDraft(aside, { ...left, kept: { as: "other", at: Date.now() } });
    void landText(qc, key, { toast, former: left }).then((fate) => {
      // «Отменить»: it waits again where it was typed for
      if (aside && fate === "undone") dropDraft(aside);
    });
  };
  const textNow = () => draftText(draftMark(key) ?? "");
  const copy = () => void copyText(textNow().text, t("record.copied"));
  const download = () => {
    const { name, text: words } = textNow();
    saveTextFile(name, words);
  };
  const discard = () => {
    if (!reads) ending.current?.("taken");
    const undo = setAside(key, draftMark(key), "removed");
    back();
    if (!undo) return;
    say(key, t("session.removed"), t("session.back"), () => {
      if (undo()) leadTo(key)?.press();
    });
  };
  const toggle = useRef(() => {});
  toggle.current = () => (reads ? write() : void ending.current?.("press"));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.code !== "KeyE") return;
      e.preventDefault();
      toggle.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const room = useRoom();
  const online = useOnline();
  const words = useTextWords();
  const inReading = useTextSaid(waiting, { onOpen: write, atTitle: true });
  // what stood in the line when the editor opened stands on in it
  const stood = useRef<{ key: string; was: Stood | null } | null>(null);
  if (reads || stood.current?.key !== key) stood.current = { key, was: stoodAt(key) };

  // once answered it stays so: the form asks for the same record, and after a refusal that is a question anew
  const asks = (x: typeof begun) => x.isPending && !x.isFetched;
  const asked = (!!about && asks(aboutRec)) || (stored && asks(begun));
  const loading = asked || templates.isPending || session.isPending;
  // the caret and the scroll of a text one comes back to
  const page = useTurn(`${step}/${key}`, key, !reads, nothing, false, loading).ref;

  if (loading) return <RegionState state="loading" />;
  const saved = loadDraft(key);
  // a text of its own is found again by its place (draftsBeside)
  const begins = saved ?? { ...emptyDraft(kind ?? "note"), ...(own && { beside: plain }) };
  const departs = kind === "deviation" || !!saved?.deviation;
  const tpl = templates.data?.find((x) => x.code === begins.kind);
  // a kind may begin with a text of its own. One that lies here with it already is taken as it is
  const bare = tpl && !departs && begins.start === undefined;
  const initial = bare ? withStart(begins, tpl, i18n.language) : begins;
  const aboutKey = tpl?.form.find((f) => f.path === "about")?.key;
  const subjects = aboutKey && initial.values[aboutKey];
  if (related?.startsWith("atm:") && aboutKey && Array.isArray(subjects) && subjects.includes(related)) {
    initial.values[aboutKey] = subjects.filter((ref) => ref !== related);
  }
  if (about && aboutKey && !initial.values[aboutKey]) initial.values[aboutKey] = [about];
  if (answers && !initial.links?.answers?.includes(answers))
    initial.links = { ...initial.links, answers: [...(initial.links?.answers ?? []), answers] };
  const aboutLabel = text((aboutRec.data?.payload as { label?: LangString } | undefined)?.label) || undefined;
  const questionLabel =
    (answers && text((begun.data?.payload as { label?: LangString } | undefined)?.label)) || undefined;
  const root = folder === "-" ? "" : folder;
  const typed: EditorSession = {
    of: {
      by: session.data ? authorOf(session.data) : "",
      crystal: writeTo || writeId || null,
      base: null,
      begun: { folder: root, related },
    },
    seen: waiting.seen,
    name: waiting.name,
    end: ending,
    stays,
    rests,
  };
  const onQueued = () => {
    // begun from a field, it lands by itself, and that text comes back; one that waits for a press is still shown here
    if (fromMap || (wanted && inApp && stageOf(key) === "ended")) back();
  };
  // a deviation goes to the crystal of «Было», and its form says so by itself
  const shutOut = reads ? waiting.waits === "closed" : !!waiting.lost && !departs;
  const before = stood.current.was;
  const inWriting =
    firstSaid(t, departs ? { ...waiting, lost: null } : waiting) ??
    // on a page of a server nothing goes out before the network is back
    (waiting.server && !online ? offlineSaid(t) : null) ??
    (before && { ...words(before.waits, waiting, before.why), stands: true });
  const said = reads ? inReading : inWriting;
  const { waits, draft: read, seen, server } = waiting;
  const drops = !!waits && sessionLine(waits, read?.session?.why, { seen, server }).drop;
  const hint = main ? t("session.own_hint", { crystal: main.name }) : undefined;
  const home = { word: t("session.own"), hint };
  // on a page of a server nobody has a crystal of their own
  const way = server ? { word: t("session.copy"), run: copy } : { ...home, run: takeHome };
  const rows = () => textRows(t, { lost: shutOut, drops, copy, download, discard });
  const line = (
    <div className="rec__meta">
      <NewPlace
        folder={root ?? newNoteFolder()}
        crystal={goes ? goes.crystal : (writeTo ?? writeId)}
        place={crystals.length > 1 ? crystals.find((c) => c.id === (crystal ?? main?.id))?.name : undefined}
      />
      {said && (
        <span className="meta__part meta__need">
          <StateLine said={said} />
        </span>
      )}
    </div>
  );
  return (
    <Frame
      page={page}
      called={t(departs ? "teamwork.deviation.title" : "edit.new_title")}
      beside={
        beside.place && (
          <Beside name={sourceName(beside.place, t)} onFold={beside.close}>
            <SourcePage source={beside.place} />
          </Beside>
        )
      }
      tools={
        <Tools
          writes
          shut={!!saved?.session?.sent || stage === "written"}
          editing={false}
          finishing={!reads}
          opening={false}
          way={shutOut ? way : null}
          onToggle={() => toggle.current()}
        >
          {/* on a phone the button stands alone while one writes */}
          {(reads ? shutOut || drops : shutOut && room !== "phone") && (
            <StepMenu label={t("page.more")} rows={rows} />
          )}
        </Tools>
      }
      state={said && <StateLine said={said} again />}
    >
      {reads ? (
        waiting.draft && (
          <TypedText draft={waiting.draft} forms={templates.data} line={line} onSource={beside.open} />
        )
      ) : departs ? (
        <Suspense fallback={<RegionState state="loading" />}>
          <DeviationForm
            key={key}
            initial={initial}
            draftKey={key}
            was={was}
            about={subject}
            home={crystal ?? main?.id ?? null}
            session={typed}
            under={line}
            onQueued={onQueued}
            onCancel={back}
          />
        </Suspense>
      ) : (
        <RecordEditor
          crystal={crystal}
          key={key}
          under={line}
          initial={initial}
          labels={{
            ...(about && aboutLabel ? { [about]: aboutLabel } : {}),
            ...(answers && questionLabel ? { [answers]: questionLabel } : {}),
          }}
          draftKey={key}
          writeTo={writeTo}
          session={typed}
          lost={waiting.lost}
          issues={saved?.session?.issues ?? (issue ? { fields: {}, sources: {}, other: [issue] } : null)}
          onKind={(code, draft) => {
            if (code !== "deviation") return false;
            // the text goes over into the form of that kind, under an address of its own
            ending.current?.("taken");
            const id = own ?? newDraftId();
            // the starting text of the kind before is not «Что не так»
            const said = untouched(draft) ? { ...draft, body: "" } : draft;
            const text = {
              ...toDeviation(said),
              beside: plain,
              session: loadDraft(key)?.session,
              wanted: draft.wanted,
            };
            // a field may wait for it, also while it is empty
            const kept = hasText(text) || !!text.wanted;
            // nothing of before stays under the address, or the starting text would be «Что не так» all the same
            if (!own || !kept) dropDraft(key);
            if (kept) saveDraft(ownDraftKey(id), text);
            const search = { kind: "deviation", was: related, about, draft: id };
            void navigate({ to: "/new", search: writeTo ? { ...search, crystal: writeTo } : search });
            return true;
          }}
          onQueued={onQueued}
          onCancel={back}
        />
      )}
    </Frame>
  );
}
