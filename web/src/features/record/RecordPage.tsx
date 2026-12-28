// The page of a record (FINAL 2–5): the title with its tools, the grey line, what the record says, its links, and one
// place beside. Each part is a file of its own; here is only which of them stands and what opens what.
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { wholeText } from "../../ui/textOf";
import { RecordSyncBanner } from "../team/RecordSync";
import { usePlaceAbout } from "../team-work/allowed";
import { answerOf } from "../team-work/answer";
import { VersionsView } from "../versions/lazy";
import { Blanks } from "../write/Blanks";
import { authorOf, editKeyOf, useWaiting } from "../write/drafts";
import { arriveOwn } from "./arrival";
import { useBeside } from "./Beside";
import { cardOnly, ownService } from "./cardOnly";
import { useValues, ValueRows } from "./Facts";
import { Failed } from "./Failed";
import { Frame } from "./Frame";
import { Groups } from "./Groups";
import { useLetters } from "./keys";
import { Meta, NeedDeed, thingOf } from "./Meta";
import { RecordMenu } from "./menu";
import { needOf, otherText } from "./need";
import { type Place, PlaceBeside } from "./Places";
import { RecordBody, RecordTitle, titleOf } from "./RecordBody";
import { useRights } from "./rights";
import { useRoom } from "./room";
import { SessionLine } from "./SessionLine";
import { Still } from "./Still";
import { TitleOffer, useTitleOffer } from "./Titles";
import { Tools } from "./Tools";
import { useNoteContext } from "./useNoteContext";
import { useWikiTarget } from "./useWikiRefs";
import { useWriting } from "./useWriting";
import "./i18n/load";
import "./record.css";

/** A record of kind document opens as a card (literature, lit-18): its own screen, loaded on request. */
const CardPage = lazy(() => import("../documents/card/CardPage"));
/** What Catalyst did at a record and what he asks there: only for a person, and only where he said something. */
const CatalystNotes = lazy(() => import("./CatalystNotes"));

type View = components["schemas"]["RecordView"];

/** The service answered that the record is not there for this person. Any other failure of a reading (no connection, a
 * fault of the service) leaves the record on the screen: an editor may be open in it (read-22 editor-2). */
const gone = (e: unknown) => e instanceof ApiError && [403, 404, 410].includes(e.status);

function Note({ view: saved }: { view: View }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const room = useRoom();
  const rights = useRights(saved);
  const { session, team } = rights;
  const writing = useWriting(saved, rights, lang);
  const { view, waiting, links, own } = writing;
  const context = useNoteContext(view, { lang, editing: writing.editing, over: writing.over });
  const values = useValues(view, true, waiting.shown ? waiting.draft?.facts : undefined);
  const takesValues = usePlaceAbout(view.crystal?.id)("parameter")?.id === view.crystal?.id;
  const target = useWikiTarget(wholeText(view.payload, lang), links, view.about);
  const { place, open, close } = useBeside<Place>();
  const { ref } = view;
  const openVersions = (at?: string, more: { step?: "merge" | "elsewhere"; base?: "taken" } = {}) => {
    const search = { view: "versions", ...(at ? { at } : {}), ...more };
    void navigate({ to: "/atom/$ref", params: { ref }, search: search as never });
  };
  useLetters({ KeyV: () => openVersions() });

  const title = titleOf(view, lang);
  const thing = thingOf(view, links);
  const out = !!view.merge?.into || !!view.away_at;
  const may = rights.may && !out;
  // what the server refused or lost has its own lines and deeds: then the grey line asks for nothing
  const stuck = team.rec?.state === "rejected" || team.rec?.state === "lost";
  const now = {
    offline: team.change === "needs_server" ? { since: team.remote?.synced_at ?? null } : null,
    answers: rights.canAnswer && !!links && !answerOf(links),
    brings: rights.canBring,
  };
  const need = stuck ? null : needOf(view, now);
  // Catalyst offers titles only for one's own records, and nothing is offered over a text that is not saved yet
  const offer = useTitleOffer(ref, may && !!session?.owner && !rights.serverPage && !team.remote);
  const answer = () => void navigate({ to: "/new", search: { kind: "decision", answers: ref } as never });
  // the open editor holds the text itself: a word is needed only when this browser cannot keep it
  const says = writing.editing ? waiting.waits === "full" : !writing.goesOn && !stuck;
  const said = says && waiting.key && waiting.waits && (
    <SessionLine
      typed={waiting}
      onOpen={writing.openEditor}
      onOwn={writing.takeOwnText}
      onGo={writing.editing ? writing.toggle : undefined}
    />
  );
  // an answer stays in the place of its question for a moment, when nothing else is left there
  const noted = useRef(false);
  noted.current ||= !!saved.catalyst || !!saved.marks?.length;
  const meta = (
    <>
      <Meta
        view={view}
        thing={thing}
        room={room}
        need={need}
        other={otherText(view)}
        offer={offer && writing.idle() && <TitleOffer recordRef={ref} offer={offer} />}
        readOnly={rights.readOnly}
        said={said || undefined}
        onVersions={(to, step) => openVersions(to, step && { step })}
        onAnswer={answer}
      />
      <div className="rec__under">
        {writing.strips}
        {stuck && view.crystal && (
          <RecordSyncBanner
            recordRef={ref}
            crystal={view.crystal}
            rec={team.rec}
            onEdit={writing.openEditor}
          />
        )}
        {own.question}
        {!writing.writing && rights.person && noted.current && (
          <Suspense fallback={null}>
            <CatalystNotes view={saved} />
          </Suspense>
        )}
      </div>
    </>
  );
  const card = rights.kind === "document" && ownService(session) && !view.merge?.into;
  return (
    <Frame
      page={writing.page}
      name={title}
      label={writing.writing ? undefined : "rec-title"}
      gone={out || view.status === "superseded"}
      beside={
        place && (
          <PlaceBeside
            place={place}
            view={view}
            saved={saved}
            may={may}
            context={context}
            owner={!!session?.owner}
            onOpen={open}
            onClose={close}
          />
        )
      }
      deeds={!said && <NeedDeed view={view} need={need} onAnswer={answer} />}
      tools={
        <Tools
          writes={rights.person && !out}
          shut={rights.shut}
          editing={writing.editing}
          finishing={writing.finishing}
          opening={writing.opening}
          onToggle={writing.toggle}
        >
          <RecordMenu
            view={view}
            saved={saved}
            rights={rights}
            writing={writing}
            linked={!!links?.length || !!view.about?.length}
            onDetails={() => open({ is: "details" })}
            onNear={() => open({ is: "near" })}
            onMerge={() => openVersions(view.versions?.other?.head, { step: "merge", base: "taken" })}
          />
        </Tools>
      }
    >
      {writing.writing ? (
        writing.editor(
          meta,
          context.onTyped,
          (source) => open({ is: "source", source }),
          (typed) => ({
            values: (
              <ValueRows rows={values.rows.filter((r) => r.ref)} onOpen={(to) => arriveOwn(to, "value")} />
            ),
            blanks: takesValues && (
              <Blanks blanks={values.blanks} draft={typed.draft} onChange={typed.change} />
            ),
            links: (
              <Groups
                view={view}
                place={thing?.ref}
                values={values.refs}
                canTie={rights.writes && !out}
                writing={typed}
              />
            ),
          }),
        )
      ) : (
        <>
          <RecordTitle view={view} id="rec-title" />
          {meta}
          <RecordBody
            view={view}
            values={values}
            target={target}
            pictures={{
              id: ref,
              own: true,
              stored: writing.over ? saved.payload : undefined,
              pasted: waiting.draft?.pasted,
            }}
            onSelection={context.onSelection}
            onSource={(s) => open({ is: "source", source: s, n: view.sources.indexOf(s) })}
            onFile={(f) => open({ is: "file", file: f })}
            empty={
              rights.writes &&
              !out && (
                <button type="button" className="morebtn rec__add" onClick={writing.openEditor}>
                  <Icon name="plus" />
                  {t("page.add_text")}
                </button>
              )
            }
          />
          {/* a document with a text of its own: the note, and its bibliography under the text */}
          {card && (
            <Suspense fallback={null}>
              <CardPage view={saved} inNote onEditing={writing.onCardForm} />
            </Suspense>
          )}
          <Groups
            view={view}
            place={thing?.ref}
            values={values.refs}
            canTie={may}
            typed={waiting.shown ? waiting.draft : null}
          />
        </>
      )}
    </Frame>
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
  const versions = view === "versions" || !!revision;
  // from here one goes to the versions by a press, and not by an address
  const read = useRef(false);
  if (!versions) read.current = true;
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
      <Suspense fallback={<Still recordRef={recordRef} />}>
        {/* another record is another screen: nothing of the previous one stays (the revision is not in the key:
            the first choice drops ?revision from the address) */}
        <VersionsView
          key={recordRef}
          recordRef={recordRef}
          at={at}
          atN={revision}
          step={step}
          base={base}
          fromPage={read.current}
        />
      </Suspense>
    );
  if (rec.isPending || session.isPending) return <RegionState state="loading" />;
  const record = rec.data;
  const lost = rec.isError && gone(rec.error);
  if (!record || lost)
    return (
      <Frame>
        <Failed
          text={lost ? errorText(rec.error, t("region.offline")) : t("page.text_failed")}
          retry={() => void rec.refetch()}
        />
      </Frame>
    );
  // the addresses of cards are the person's own: a server page and a shared service show the record as a note
  const alone = (!waits && cardOnly(record, cardOpen === record.ref)) || cardEditing === record.ref;
  if (alone && ownService(who)) {
    if (cardOpen !== record.ref) setCardOpen(record.ref);
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        <CardPage key={record.ref} view={record} onEditing={(on) => setCardEditing(on ? record.ref : null)} />
      </Suspense>
    );
  }
  return <Note key={record.ref} view={record} />;
}
