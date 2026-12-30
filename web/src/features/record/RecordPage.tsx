// The page of a record (FINAL 2–6): the title with its tools, the grey line, what the record says, its links, and the
// panel at the right. A version of it stands in the same place, with what changed in it. Each part is a file of its
// own; here is only which of them stands and what opens what.
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { Icon } from "../../ui/icons";
import { fadeIn } from "../../ui/motion/slide";
import { RegionState } from "../../ui/RegionState";
import { wholeText } from "../../ui/textOf";
import { useCorePlugin } from "../settings/store";
import { RecordSyncBanner } from "../team/RecordSync";
import { usePlaceAbout } from "../team-work/allowed";
import { answerOf } from "../team-work/answer";
import { runsHere } from "../text/run";
import type { Asked } from "../versions/Desk";
import { Desk, Joining } from "../versions/lazy";
import { Blanks } from "../write/Blanks";
import { authorOf, draftMark, editKeyOf, useWaiting } from "../write/drafts";
import type { Lost } from "../write/session";
import { arriveOwn } from "./arrival";
import { useValues, ValueRows } from "./Facts";
import { Failed, KnownTitle } from "./Failed";
import { Frame } from "./Frame";
import { Groups } from "./Groups";
import { useChord, useLetters } from "./keys";
import { Meta, NeedDeed, thingOf } from "./Meta";
import { RecordMenu } from "./menu";
import { needOf, otherText } from "./need";
import { idOf, neighboursOf } from "./neighbours";
import { firstPaper, PanelBeside } from "./Places";
import { RecordBody, RecordTitle, titleOf } from "./RecordBody";
import { atomRef, recordPath, samePage } from "./ref";
import { useRights } from "./rights";
import { useRoom } from "./room";
import { StateLine } from "./StateLine";
import { Still } from "./Still";
import { type Stand, useSlots } from "./slots";
import { TitleOffer, useTitleOffer } from "./Titles";
import { Tools } from "./Tools";
import { useCard } from "./useCard";
import { useGroups } from "./useGroups";
import { useNoteContext } from "./useNoteContext";
import { forgetPanel, usePanel } from "./usePanel";
import { useWikiTarget } from "./useWikiRefs";
import { useWriting } from "./useWriting";
import { useVoice } from "./voice/useVoice";
import "./i18n/load";
import "./record.css";

/** What Catalyst did at a record and what he asks there: only for a person, and only where he said something. */
const CatalystNotes = lazy(() => import("./CatalystNotes"));
/** Only the text typed over a record is here, and the record is not. */
const LeftText = lazy(() => import("./LeftText"));

type View = components["schemas"]["RecordView"];

/** The service answered that the record is not there for this person. Any other failure of a reading (no connection, a
 * fault of the service) leaves the record on the screen: an editor may be open in it (read-22 editor-2). */
const gone = (e: unknown) => e instanceof ApiError && [403, 404, 410].includes(e.status);

/** Everything of a version but its title and the line under it. */
const TEXT = ":scope > :not(.rec__title, .rec__meta, .rec__under)";

function Note({
  view: saved,
  gone,
  address,
}: {
  view: View;
  /** The service has the record no more for this person, and what was typed over it lies here. */
  gone: Lost | null;
  address: Asked;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const room = useRoom();
  const phone = room === "phone";
  const rights = useRights(saved);
  const { session, team } = rights;
  // what the history says of the middle (versions/Desk.tsx): an old version, or the present text with its last step
  const [stand, setStand] = useState<Stand | null>(null);
  const joins = !!stand?.joins;
  const writing = useWriting(saved, rights, lang, joins, gone);
  const { view, waiting, links, own, editing, joining, stepAside, lost } = writing;
  const { ref } = view;
  const card = useCard(saved, rights, writing.writing);
  const context = useNoteContext(view, { lang, editing, over: writing.over });
  const takesValues = usePlaceAbout(view.crystal?.id)("parameter")?.id === view.crystal?.id;

  const slots = useSlots();
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const onStand = useCallback(
    (next: Stand | null) => {
      if (next?.joins) stepAside();
      setStand(next);
    },
    [stepAside],
  );
  const past = stand?.old && !editing ? stand : null;
  const step = stand && !stand.old && !joins && !editing ? stand : null;
  const base = (past ?? step)?.base;
  const shown = past ? (past.view ?? saved) : step ? saved : view;
  const typed = waiting.shown ? waiting.draft : null;
  const today = useValues(view, true, typed?.facts);
  const its = useValues(shown, !past);
  const values = past || step ? its : today;
  const target = useWikiTarget(wholeText(shown.payload, lang), links, shown.about);

  const thing = thingOf(view, links);
  const near = useGroups(view, thing?.ref, today.refs, typed);
  const lines = [...near.shape.lines, ...near.shape.rest];
  const neighbours = neighboursOf(thing, lines, near.first, near.stands, lang);
  // the thing of the grey line is no reason for a map
  const showLinks = useCorePlugin("map.record");
  const around = neighbours.some((x) => !thing || idOf(x.ref) !== idOf(thing.ref));
  const named = useRef(false);
  named.current ||= address.asked;
  const panel = usePanel({
    room,
    has: {
      versions: (view.version_count ?? 0) > 1 || named.current,
      source: !!firstPaper(shown),
      around: !showLinks ? false : near.state === "wait" ? undefined : around,
    },
    // a version chosen in the rows stands here before its address comes: «Исходник» opened meanwhile stays
    asked: address.asked || !!stand?.old,
    away: !!joining || joins,
    paper: firstPaper(shown),
  });
  const history = panel.name === "versions";
  const rows = !history ? undefined : phone ? "card" : panel.over ? undefined : "beside";
  const desk = history || (!!panel.name && !!past) || joins;
  // no version is chosen any more: the address names none
  const chosen = desk && !panel.clean;
  const had = useRef(chosen);
  const { page, asked } = address;
  useEffect(() => {
    if (had.current && !chosen && asked) void navigate(samePage(page));
    had.current = chosen;
  }, [chosen, asked, page, navigate]);
  // the rows stay beside the text one writes, and none of them is chosen
  const rest = useRef(panel.rest);
  rest.current = panel.rest;
  useLayoutEffect(() => {
    if (editing) rest.current();
  }, [editing]);
  // another version comes in the place of this one by its text alone
  const last = useRef<string>(undefined);
  useLayoutEffect(() => {
    const now = stand?.id;
    if (last.current && now && last.current !== now && !stand.still)
      for (const part of column?.querySelectorAll<HTMLElement>(TEXT) ?? []) fadeIn(part);
    last.current = now;
  }, [stand, column]);

  const leave = () => {
    if (editing) writing.leave();
  };
  // an address that names a version ends the writing, as every way into the history does
  const leaves = useRef(leave);
  leaves.current = leave;
  // biome-ignore lint/correctness/useExhaustiveDependencies: with every address of a version
  useLayoutEffect(() => {
    if (asked) leaves.current();
  }, [asked, address.at]);
  const toNow = useRef(() => {});
  /** «История» at the present text; there already, the panel folds. */
  const toVersions = () => {
    const here = history && !panel.over;
    if (past) toNow.current();
    if (here && past) return;
    if (!here) leave();
    panel.press("versions");
  };
  const openVersion = (search: { at?: string; step?: "merge" | "elsewhere"; base?: "taken" }) => {
    leave();
    void navigate(samePage(page, { view: "versions", ...search }));
  };
  const blocked = !!joining || joins;
  useLetters({ KeyV: panel.names.includes("versions") && !blocked ? toVersions : undefined });
  const toSource = (source: View["sources"][number], n?: number) =>
    panel.press("source", { is: "source", source, n });
  const toText = () => {
    if (panel.over !== "text") panel.extra("text");
    else (panel.back ?? panel.fold)();
  };
  // a version without a text here has no plain text either
  const plain = !past?.blank || panel.over === "text";
  useChord("Backslash", editing || blocked || !plain ? undefined : toText);

  // a list of references leads here to a field that stands empty: the writing opens with the cursor in it. Once it is
  // over, the address asks no more
  const field = rights.writes ? card?.field : undefined;
  const begin = useRef(() => {});
  begin.current = () => {
    if (!editing) writing.openEditor();
  };
  const filling = useRef(false);
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);
  useEffect(() => {
    if (field) begin.current();
  }, [field]);
  useEffect(() => {
    if (editing) filling.current = !!field;
    else if (filling.current) {
      filling.current = false;
      void navigate({ ...recordPath(ref), replace: true, resetScroll: false });
    }
  }, [editing, field, ref, navigate]);

  const out = !!view.merge?.into || !!view.away_at;
  // over an old version the voice is silent: it changes the present text alone
  const voice = useVoice(writing, rights, out, !!past || joins);
  const may = rights.may && !out && !lost;
  // what the server refused or lost has its own lines and deeds: then the grey line asks for nothing
  const stuck = team.rec?.state === "rejected" || team.rec?.state === "lost";
  const now = {
    offline: team.change === "needs_server" ? { since: team.remote?.synced_at ?? null } : null,
    answers: rights.canAnswer && !!links && !editing && !answerOf(links),
    brings: rights.canBring,
    links,
  };
  const need = stuck ? null : needOf(view, now);
  // Catalyst offers titles only for one's own records, and nothing is offered over a text that is not saved yet
  const offer = useTitleOffer(ref, may && !!session?.owner && !rights.serverPage && !team.remote);
  const answer = () => void navigate({ to: "/new", search: { kind: "decision", answers: ref } as never });
  const said = stuck && !editing ? null : writing.said;
  const told = !said && need?.is === "replaced" ? need.by.ref : undefined;
  const { takeHome } = writing;
  const home = {
    word: t("session.own"),
    hint: own.main && t("session.own_hint", { crystal: own.main }),
    busy: own.busy,
  };
  // on a page of a server nobody has a crystal of their own
  const way = takeHome ? { ...home, run: takeHome } : { word: t("session.copy"), run: writing.copy };
  // an answer stays in the place of its question for a moment, when nothing else is left there
  const noted = useRef(false);
  noted.current ||= !!saved.catalyst || !!saved.marks?.length;
  if (joining)
    return (
      <Suspense fallback={<Still recordRef={ref} />}>
        <Joining
          aim={joining.aim}
          title={joining.title}
          home={saved.crystal?.id}
          onDone={() => {
            joining.close();
            requestAnimationFrame(() => document.querySelector<HTMLElement>(".rec__tools button")?.focus());
          }}
          onCancel={() => {
            joining.close();
            // back to the button that opened it
            requestAnimationFrame(() => document.querySelector<HTMLElement>(".sessline .smallbtn")?.focus());
          }}
          onBack={() => {
            if (onPage.current) return void writing.openJoin();
            arriveOwn(ref, "join");
            void navigate(recordPath(ref));
          }}
        />
      </Suspense>
    );
  const { put } = slots;
  const line = (
    <Meta
      view={shown}
      thing={thing}
      room={room}
      need={need}
      other={otherText(view)}
      offer={offer && !stand && writing.idle() && <TitleOffer recordRef={ref} offer={offer} />}
      readOnly={rights.readOnly}
      said={said && <StateLine said={said} />}
      live={writing.live && <StateLine said={writing.live} />}
      rows={rows}
      tail={step ? put.tail : undefined}
      onVersions={(at, to) => (at || to ? openVersion({ at, step: to }) : toVersions())}
      onAnswer={answer}
    />
  );
  const under = (
    <div ref={put.under} className="rec__under">
      {!past && stuck && view.crystal && (
        <RecordSyncBanner recordRef={ref} crystal={view.crystal} rec={team.rec} onEdit={writing.openEditor} />
      )}
      {!past && own.question}
      {!past && !writing.writing && rights.person && noted.current && (
        <Suspense fallback={null}>
          <CatalystNotes view={saved} />
        </Suspense>
      )}
    </div>
  );
  const beside = (panel.there || (phone && !!panel.over)) && (
    <PanelBeside
      panel={panel}
      phone={phone}
      view={view}
      shown={shown}
      saved={saved}
      may={may && !past}
      context={context}
      owner={!!session?.owner}
      neighbours={neighbours}
      rows={<div ref={put.rows} />}
    />
  );
  const reading = () => (
    <>
      <RecordTitle view={shown} base={base} id="rec-title" />
      {past ? <div ref={put.line} className="rec__meta vline" /> : line}
      {under}
      {past?.blank ? (
        <div ref={put.blank} className="rec__blank" />
      ) : (
        <RecordBody
          view={shown}
          base={base}
          preview={past ? undefined : voice.preview}
          values={values}
          card={past ? null : card}
          target={target}
          pictures={
            past
              ? { id: ref, kept: true }
              : {
                  id: ref,
                  own: true,
                  stored: writing.over && !step ? saved.payload : undefined,
                  pasted: waiting.draft?.pasted,
                  runs: runsHere(session?.run_port),
                }
          }
          onSelection={past || step ? undefined : context.onSelection}
          onSource={(source) => toSource(source, shown.sources.indexOf(source))}
          onFile={(file) => panel.press("source", { is: "file", file })}
          empty={
            rights.writes &&
            !out &&
            !lost &&
            !past && (
              <button type="button" className="morebtn rec__add" onClick={writing.openEditor}>
                <Icon name="plus" />
                {t("page.add_text")}
              </button>
            )
          }
        />
      )}
      {!past && card?.groups}
      {!past && (
        <Groups
          view={shown}
          place={thing?.ref}
          values={values.refs}
          canTie={may}
          typed={step ? null : typed}
          told={told}
        />
      )}
    </>
  );
  return (
    <>
      {!joins && (
        <Frame
          page={writing.page}
          of={ref}
          name={titleOf(shown, lang)}
          label={writing.writing ? undefined : "rec-title"}
          gone={!past && (out || view.status === "superseded")}
          top={rows === "card" && <div ref={put.card} />}
          into={setColumn}
          beside={beside}
          gives={panel.gives}
          // the line of an old version is not about the typed text
          state={said && !past && <StateLine said={said} again />}
          deeds={
            <>
              {!said && !past && <NeedDeed view={view} need={need} onAnswer={answer} />}
              {(past || step) && <span ref={put.bar} className="rec__slot" />}
            </>
          }
          tools={
            <Tools
              writes={rights.person && !out && !past}
              shut={rights.shut}
              editing={editing}
              finishing={writing.finishing}
              opening={writing.opening}
              way={lost && !past ? way : null}
              onToggle={writing.toggle}
            >
              <span ref={put.tools} className="rec__slot" />
              {/* on a phone the button stands alone while one writes */}
              {!past && !(lost && writing.writing && phone) && (
                <RecordMenu
                  view={view}
                  saved={saved}
                  rights={rights}
                  writing={writing}
                  onVoice={voice.say}
                  card={!!card?.deeds}
                  linked={!!links?.length || !!view.about?.length}
                  onDetails={() => panel.extra("details")}
                  onNear={() => panel.extra("near")}
                  onMerge={() =>
                    openVersion({ at: view.versions?.other?.head, step: "merge", base: "taken" })
                  }
                />
              )}
            </Tools>
          }
        >
          {writing.writing
            ? writing.editor(
                <>
                  {line}
                  {under}
                </>,
                context.onTyped,
                toSource,
                (text) => ({
                  values: (
                    <ValueRows
                      rows={values.rows.filter((r) => r.ref)}
                      onOpen={(to) => arriveOwn(to, "value")}
                    />
                  ),
                  card: card?.fields(text),
                  blanks: takesValues && !lost && (
                    <Blanks blanks={values.blanks} draft={text.draft} onChange={text.change} />
                  ),
                  links: (
                    <Groups
                      view={view}
                      place={thing?.ref}
                      values={values.refs}
                      canTie={rights.writes && !out && !lost}
                      writing={text}
                    />
                  ),
                }),
                voice.editor,
              )
            : reading()}
          {voice.strip}
        </Frame>
      )}
      {desk && (
        <Suspense fallback={null}>
          <Desk
            view={saved}
            address={address}
            slots={slots.at}
            column={column}
            panel={panel}
            phone={phone}
            rows={!!rows}
            covered={!!panel.over}
            draft={waiting.key ?? undefined}
            toNow={toNow}
            onStand={onStand}
            editing={editing}
            onLeave={() => leaves.current()}
          />
        </Suspense>
      )}
    </>
  );
}

export function RecordPage({
  recordRef,
  view,
  revision,
  at,
  step,
  base,
}: {
  recordRef: string;
  /** The address names the versions: the history stands open at the chosen one. */
  view?: "versions";
  /** An old address: the version of this number. */
  revision?: number;
  /** The chosen version. */
  at?: string;
  step?: "merge" | "elsewhere";
  /** The merge opened from the send window compares from the taken text. */
  base?: "taken";
}) {
  const { t } = useTranslation();
  const rec = useQuery(q.record(recordRef));
  const session = useQuery(q.session());
  // the panel goes along from record to record, and not over another page
  useEffect(() => forgetPanel, []);
  const ref = rec.data?.ref ?? atomRef(recordRef);
  const own = session.data ? editKeyOf(ref, authorOf(session.data) || null) : null;
  const waits = useWaiting(own);
  const typed = waits || (!!own && draftMark(own) !== null);
  if (rec.isPending || session.isPending) return <RegionState state="loading" />;
  const record = rec.data;
  const lost = rec.isError && gone(rec.error);
  const { status, code } = rec.error instanceof ApiError ? rec.error : { status: 0, code: "" };
  // what was typed over it is not lost with it
  if (!record || (lost && !typed)) {
    const failed = (
      <Frame>
        {!lost && status !== 401 && code !== "session_old" && <KnownTitle recordRef={ref} />}
        <Failed
          text={lost ? errorText(rec.error, t("region.offline")) : t("page.text_failed")}
          retry={() => void rec.refetch()}
        />
      </Frame>
    );
    // a window out of date says nothing of the record: it opens anew first
    if (!lost || !own || !waits || code === "session_old") return failed;
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        <LeftText key={own} recordRef={ref} at={own} closed={status === 403} otherwise={failed} />
      </Suspense>
    );
  }
  const why = status === 403 ? "closed" : "record_closed";
  const asked = view === "versions" || !!revision;
  const address: Asked = { page: recordRef, asked, at, atN: revision, step, base };
  // another record is another page: nothing of the one before stays
  return <Note key={record.ref} view={record} gone={lost ? why : null} address={address} />;
}
