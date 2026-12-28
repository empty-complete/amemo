// The versions of a record (FINAL 6): the column shows the chosen one as the record itself, with what changed in it
// marked, the rows stand beside it (in a narrow page in a card over the title), and the line under the title holds
// what can be done with the version. The address: /atom/<ref>?view=versions&at=<version>.
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { IconButton, Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { fadeIn } from "../../ui/motion/slide";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { wholeText } from "../../ui/textOf";
import { type Arrival, arriveOwn } from "../record/arrival";
import { Beside, useBeside } from "../record/Beside";
import { useValues } from "../record/Facts";
import { Failed } from "../record/Failed";
import { Frame } from "../record/Frame";
import { useLetters } from "../record/keys";
import { type Place, PlaceBeside } from "../record/Places";
import { RecordBody, RecordTitle, titleOf } from "../record/RecordBody";
import { useRights } from "../record/rights";
import { useRoom } from "../record/room";
import { SessionLine } from "../record/SessionLine";
import { Still } from "../record/Still";
import { Tools } from "../record/Tools";
import { useTyped } from "../record/typed";
import { useWikiTarget } from "../record/useWikiRefs";
import { landOwnSaves } from "../write/afterOwnSaves";
import { loadDraft } from "../write/drafts";
import { showPage } from "../write/land";
import { Joining } from "./Joining";
import { baseOf } from "./tree";
import { useChanges } from "./useChanges";
import { type JoinOf, useDeeds, type VersionDeed } from "./useDeeds";
import { useRowWord } from "./useRowWord";
import { useVersions, type Versions } from "./useVersions";
import { chosenRow, VersionCard } from "./VersionCard";
import { Others, VersionList } from "./VersionList";
import { Who } from "./Who";
import { shortDate, wholeDate } from "./words";
import "./i18n/load";
import "./versions.css";

type View = components["schemas"]["RecordView"];

/** Everything of a version but its title and the line under it. */
const TEXT = ":scope > :not(.rec__title, .rec__meta, .rec__under)";

/** The text of a version: the same parts as those of the record, and what changed in each of them. */
function VersionText({
  view,
  base,
  recordRef,
  onOpen,
}: {
  view: View;
  base: View | undefined;
  recordRef: string;
  onOpen: (place: Place) => void;
}) {
  const { i18n } = useTranslation();
  const values = useValues(view, false);
  const links = useQuery(q.links(recordRef)).data;
  const target = useWikiTarget(wholeText(view.payload, i18n.language), links, view.about);
  return (
    <RecordBody
      view={view}
      base={base}
      values={values}
      target={target}
      pictures={{ id: recordRef, kept: true }}
      onSource={(source) => onOpen({ is: "source", source })}
      onFile={(file) => onOpen({ is: "file", file })}
    />
  );
}

/** The named deeds, each with what becomes of the texts as its hint. */
const Deeds = ({ named }: { named: readonly VersionDeed[] }) =>
  named.map((x) => (
    <Tip key={x.id} text={x.hint}>
      <Button className="smallbtn" isDisabled={x.disabled} onPress={x.run}>
        {x.label}
      </Button>
    </Tip>
  ));

/** «6 изменений ↓», then «2 из 6 ↓». */
function Counter({ count, at, next }: Pick<ReturnType<typeof useChanges>, "count" | "at" | "next">) {
  const { t } = useTranslation();
  return (
    <Tip text={`${t("versions.next_change")} N`}>
      <Button className="golink vcount" onPress={next}>
        <span>
          {at ? t("versions.change_at", { n: at, total: count }) : t("versions.changes", { count })}
        </span>
        <Icon name="down" size={14} />
      </Button>
    </Tip>
  );
}

type Opened = {
  recordRef: string;
  /** «Объединить…» of the record: the joining with the version of the address opens at once; elsewhere: the rows of
   * the other crystals do. */
  step?: "merge" | "elsewhere";
  /** That joining was opened from the send window: compared from the taken text. */
  base?: "taken";
  /** Opened from the page of the record, not by an address: the list takes the focus. */
  fromPage?: boolean;
};

function Shown({
  versions,
  view,
  graph,
  recordRef,
  step,
  base: joinFrom,
  fromPage,
}: Opened & { versions: Versions; view: View; graph: VersionGraph }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const room = useRoom();
  const wide = room === "wide";
  const rights = useRights(view);
  const typed = useTyped(view);
  useEffect(() => showPage(recordRef, { onApart: () => {} }), [recordRef]);
  // the list is to have what was typed a moment ago: here it does not wait for its time to undo. Not at once: the
  // editor left for this page ends its text in this very step
  const { key } = typed;
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => {
      if (loadDraft(key)?.session?.state === "ended") void landOwnSaves(recordRef).catch(() => undefined);
    }, 0);
    return () => clearTimeout(timer);
  }, [key, recordRef]);
  const { place, open, close } = useBeside<Place>();
  const [marks, setMarks] = useState(true);
  const [rowsOpen, setRowsOpen] = useState(step === "elsewhere");
  const [joining, setJoining] = useState<JoinOf | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const column = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // the row of the version takes the focus when the versions open and after a deed, unless something else has it
  const moved = useRef(!!fromPage);
  // the arrow keys go through the versions without a motion
  const byKeys = useRef(false);
  const { node: chosen, drawn, now } = versions;
  const deeds = useDeeds({
    recordRef,
    view,
    graph,
    legacy: versions.legacy,
    onShow: (id) => {
      moved.current = true;
      byKeys.current = false;
      if (id) versions.pick(id);
      else versions.toNow();
    },
    onJoin: setJoining,
  });

  useEffect(() => {
    if (!chosen || !moved.current) return;
    moved.current = false;
    if (document.activeElement === document.body) chosenRow(list.current)?.focus({ preventScroll: true });
  }, [chosen]);
  // «Вернуться» of a joining asks the versions that are open now
  const asked = useRef(false);
  const asks = step === "merge";
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the version of the address is here
  useEffect(() => {
    if (!asks) asked.current = false;
    else if (chosen && versions.arrived && !asked.current) {
      asked.current = true;
      deeds.join(chosen, joinFrom);
    }
  }, [asks, chosen, versions.arrived]);

  const toRecord = useCallback(
    async (at?: Arrival) => {
      // its page opens with the editor, or with the joining of what is typed
      if (at) arriveOwn(recordRef, at);
      await navigate({ to: "/atom/$ref", params: { ref: recordRef }, search: {} as never, replace: true });
      if (at) return;
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".meta__said .golink")?.focus());
    },
    [navigate, recordRef],
  );
  const leave = useCallback(() => void toRecord(), [toRecord]);
  const ownEsc = !wide && !place && !joining;
  useEffect(() => {
    if (!ownEsc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (rowsOpen) setRowsOpen(false);
      else leave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ownEsc, rowsOpen, leave]);

  /** «Вернуться» of its toast, also after one has left the versions. */
  const backTo = (was: JoinOf) => {
    if (here.current) return setJoining(was);
    const base = was.aim.kind === "merge" ? was.aim.base : undefined;
    const search = { view: "versions", at: was.node.id, step: "merge", ...(base && { base }) };
    void navigate({ to: "/atom/$ref", params: { ref: recordRef }, search: search as never });
  };

  const node = drawn?.node;
  const text = drawn?.view;
  const was = marks ? drawn?.was : undefined;
  const compared = !!node && !!drawn?.base;
  const changes = useChanges(column, `${node?.id} ${drawn?.base?.id} ${marks} ${!!joining}`);
  // another version comes in the place of this one by its text alone
  const last = useRef(node?.id);
  useLayoutEffect(() => {
    if (last.current && node && last.current !== node.id && !byKeys.current)
      for (const part of column.current?.querySelectorAll<HTMLElement>(TEXT) ?? []) fadeIn(part);
    last.current = node?.id;
  }, [node]);
  useLetters({
    KeyV: joining ? undefined : versions.toNow,
    KeyD: compared && !joining ? () => setMarks(!marks) : undefined,
    KeyN: changes.count ? changes.next : undefined,
  });

  const menuOf = (n: VersionNode, inList: boolean): MenuRow[] => {
    const { named, rows } = deeds.deedsOf(n);
    const { copyLink } = deeds;
    const usual = versions.compared === n.id;
    const compare = {
      id: "compare",
      label: t("versions.act.compare_with"),
      run: () => versions.compare(n.id),
    };
    const groups: MenuRow[][] = [
      inList ? named.map(({ id, label, disabled, run }) => ({ id, label, disabled, run })) : [],
      rows,
      inList && usual
        ? [{ id: "usual", label: t("versions.act.compare_usual"), run: () => versions.compare(undefined) }]
        : inList && n.has_text && n.id !== chosen?.id
          ? [compare]
          : [],
      [{ id: "link", label: t("versions.act.copy_link"), run: () => copyLink(n) }],
    ];
    return groups
      .filter((group) => group.length)
      .flatMap((group, i) => group.map((x, j) => (i && !j ? { ...x, apart: true } : x)));
  };

  const rows = (
    <div ref={list}>
      <VersionList
        graph={graph}
        recordRef={recordRef}
        chosen={chosen?.id}
        base={marks ? versions.base?.id : undefined}
        shown={versions.shown}
        menu={(n) => menuOf(n, true)}
        onChoose={(id, keys) => {
          byKeys.current = !!keys;
          deeds.forget();
          versions.pick(id);
          if (!keys) setRowsOpen(false);
        }}
        onUnfold={versions.unfold}
        earlier={
          versions.earlier && (
            <button
              type="button"
              className="morebtn vs__fold"
              disabled={versions.busy}
              onClick={versions.earlier}
            >
              {t("versions.more_nodes")}
            </button>
          )
        }
      />
      <Others
        graph={graph}
        recordRef={recordRef}
        family={view.versions?.family}
        elsewhere={step === "elsewhere"}
      />
    </div>
  );

  const present = !!node && node.id === now?.id;
  const out = !!view.merge?.into || !!view.away_at;
  const named = node ? deeds.deedsOf(node).named : [];
  // others wrote since the proposal began: why it is not simply accepted
  const from =
    node?.proposal && node.can.includes("merge") && !node.can.includes("accept")
      ? baseOf(graph, graph.nodes, node, recordRef)
      : undefined;
  const counter = changes.count > 0 && (changes.far || changes.at > 0) && <Counter {...changes} />;
  const act = (named.length > 0 || counter) && (
    <>
      <Deeds named={named} />
      {counter}
    </>
  );
  // a page of the source stands over the rows: the line says what the row said
  const said = wide && place && node && (
    <span className="meta__said">
      <span className="meta__part">
        <Who node={node} />
      </span>
      <Word graph={graph} node={node} recordRef={recordRef} />
      <time className="meta__part" dateTime={node.at}>
        {wholeDate(node.at, lang)}
      </time>
      <span className="meta__part">
        <Tip text={t("versions.act.copy_link")}>
          <Button className="golink" onPress={() => deeds.copyLink(node)}>
            <span className="vs__code">{node.code ?? node.n}</span>
            <Icon name="copy" size={14} />
          </Button>
        </Tip>
      </span>
    </span>
  );
  const line = (
    <div className="rec__meta vline">
      {said}
      {/* no version holds what is typed and not saved */}
      {present && typed.waits && (
        <span className="meta__part meta__need">
          <SessionLine
            typed={typed}
            onOpen={() => void toRecord("text")}
            onJoin={() => void toRecord("join")}
          />
        </span>
      )}
      {act && (
        <span className="meta__part vline__deeds">
          {from && (
            <span className="vline__since">
              {t("versions.change_of", { date: shortDate(from.at, lang) })}
            </span>
          )}
          {act}
        </span>
      )}
    </div>
  );

  const title = titleOf(text ?? view, lang);
  if (joining)
    return (
      <Joining
        aim={joining.aim}
        title={title}
        home={view.crystal?.id}
        crystal={joining.crystal}
        onDone={(made, settle) => {
          setJoining(null);
          if (made) deeds.joined(joining, made, settle);
        }}
        onCancel={() => {
          setJoining(null);
          requestAnimationFrame(() => chosenRow(list.current)?.focus({ preventScroll: true }));
        }}
        onBack={() => backTo(joining)}
      />
    );
  const body = versions.missing ? (
    <p className="muted">{t("versions.not_here")}</p>
  ) : drawn?.failed ? (
    <Failed retry={versions.retryText} />
  ) : node && !node.has_text ? (
    <p className="muted">{t("versions.no_text")}</p>
  ) : (
    // while the versions come the record of today stands here, so that nothing jumps
    <VersionText view={text ?? view} base={text && was} recordRef={recordRef} onOpen={open} />
  );
  const card = !wide && (
    <VersionCard
      count={view.version_count ?? graph.nodes.filter((n) => !n.technical).length}
      node={chosen}
      open={rowsOpen}
      focused={!!fromPage && step !== "elsewhere"}
      onOpen={setRowsOpen}
      onClose={leave}
    >
      {rows}
    </VersionCard>
  );
  const beside = place ? (
    <PlaceBeside
      place={place}
      view={text ?? view}
      saved={view}
      may={false}
      owner={false}
      onOpen={open}
      onClose={close}
    />
  ) : (
    wide && (
      <Beside name={t("page.versions")} focused={false} onClose={leave}>
        {rows}
      </Beside>
    )
  );
  return (
    <Frame
      of={recordRef}
      name={title}
      label="rec-title"
      top={card}
      beside={beside}
      deeds={act}
      tools={
        node && (
          <>
            {compared && (
              <IconButton
                icon="changes"
                label={t("versions.changed")}
                aria-pressed={marks}
                onPress={() => setMarks(!marks)}
              />
            )}
            <Tools
              writes={present && rights.person && !out}
              shut={rights.shut}
              editing={false}
              finishing={false}
              opening={false}
              onToggle={() => void toRecord("text")}
            >
              <StepMenu label={t("page.more")} rows={() => menuOf(node, false)} />
            </Tools>
          </>
        )
      }
    >
      <div ref={column}>
        <RecordTitle view={text ?? view} base={text && was} id="rec-title" />
        {line}
        {deeds.question && <div className="rec__under">{deeds.question}</div>}
        {body}
      </div>
      <p className="sr-only" role="status">
        {changes.at > 0
          ? t("versions.said_at", { n: changes.at, total: changes.count })
          : compared && marks && t("versions.said", { count: changes.count })}
      </p>
    </Frame>
  );
}

/** Whose version it is or how it came about, as its row says it. */
function Word({ graph, node, recordRef }: { graph: VersionGraph; node: VersionNode; recordRef: string }) {
  const word = useRowWord(graph, recordRef)(node);
  return word && <span className={`meta__part${word.warn ? " meta__warn" : ""}`}>{word.text}</span>;
}

export function VersionsView({
  at,
  atN,
  ...rest
}: Opened & {
  /** The chosen version, by its short code, its own id or the one it has on every computer. */
  at?: string;
  /** An old link to a revision of the record by its number (?revision=n). */
  atN?: number;
}) {
  const versions = useVersions(rest.recordRef, at, atN);
  const { record, graph } = versions;
  if (record.data && graph) return <Shown {...rest} versions={versions} view={record.data} graph={graph} />;
  if (!versions.failure) return <Still recordRef={rest.recordRef} />;
  const retry = () => {
    void record.refetch();
    versions.retry();
  };
  return (
    <Frame>
      <Failed text={versions.failureText()} retry={retry} />
    </Frame>
  );
}
