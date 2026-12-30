// The history of a record (FINAL 6): its rows in the panel, on a phone in a card over the title, and what belongs to the
// chosen version. The page itself draws the text of that version with what changed in it (record/RecordPage.tsx); from
// here come the pieces it keeps a place for (record/slots.ts). The address: /atom/<ref>?view=versions&at=<version>.
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { IconButton, Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Swap } from "../../ui/motion/Swap";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { Failed } from "../record/Failed";
import { useLetters } from "../record/keys";
import { titleOf } from "../record/RecordBody";
import type { Place, Slots, Stand } from "../record/slots";
import type { Panel } from "../record/usePanel";
import { landOwnSaves } from "../write/afterOwnSaves";
import { loadDraft } from "../write/drafts";
import { Joining } from "./Joining";
import { baseOf } from "./tree";
import { useChanges } from "./useChanges";
import { type JoinOf, useDeeds, type VersionDeed } from "./useDeeds";
import { useRowWord } from "./useRowWord";
import { useVersions } from "./useVersions";
import { chosenRow, VersionCard } from "./VersionCard";
import { Others, useVersionRows, VersionList } from "./VersionList";
import { Who } from "./Who";
import { shortDate, wholeDate } from "./words";
import "./i18n/load";
import "./versions.css";

type View = components["schemas"]["RecordView"];

/** What the address says of the versions. */
export type Asked = {
  /** The record as the address names it. */
  page: string;
  /** It names them at all. */
  asked: boolean;
  /** The chosen version, by its short code, its own id or the one it has on every computer. */
  at?: string;
  /** An old link to a revision of the record by its number (?revision=n). */
  atN?: number;
  /** «Объединить…» of the record: the joining with that version opens at once; elsewhere: the rows of the other
   * crystals do. */
  step?: "merge" | "elsewhere";
  /** That joining was opened from the send window: compared from the taken text. */
  base?: "taken";
};

type Props = {
  /** The stored record. */
  view: View;
  address: Asked;
  slots: Slots;
  /** The column of the text. */
  column: HTMLElement | null;
  panel: Pick<Panel, "clean" | "marks" | "setMarks" | "focus" | "fold" | "step">;
  phone: boolean;
  /** The rows are in sight, on a phone their card. */
  rows: boolean;
  /** Something lies over the page of a phone. */
  covered: boolean;
  /** The key of the text typed over the record. */
  draft: string | undefined;
  /** «Нынешняя» for the keys of the page. */
  toNow: RefObject<() => void>;
  onStand: (stand: Stand | null) => void;
  /** The text of the page is being written. */
  editing: boolean;
  /** The writing ends, as by every way into the history. */
  onLeave: () => void;
};

/** The named deeds, all as wide as the widest, each with what becomes of the texts as its hint. */
const Deeds = ({ named }: { named: readonly VersionDeed[] }) => (
  <span className="vdeeds">
    {named.map((x) => (
      <Tip key={x.id} text={x.hint}>
        <Button className="smallbtn" isDisabled={x.disabled} onPress={x.run}>
          {x.label}
        </Button>
      </Tip>
    ))}
  </span>
);

/** «6 изменений ↓», then «2 из 6 ↓». */
function Counter({ count, at, next }: Pick<ReturnType<typeof useChanges>, "count" | "at" | "next">) {
  const { t } = useTranslation();
  return (
    <Tip text={`${t("versions.next_change")} N`}>
      <Button className="golink vcount" onPress={next}>
        <Swap>
          {at ? t("versions.change_at", { n: at, total: count }) : t("versions.changes", { count })}
        </Swap>
        <Icon name="down" size={14} />
      </Button>
    </Tip>
  );
}

/** The whole line of a version whose row is not in sight. */
function Said({
  graph,
  node,
  recordRef,
  onCopy,
}: {
  graph: VersionGraph;
  node: VersionNode;
  recordRef: string;
  onCopy: () => void;
}) {
  const { t, i18n } = useTranslation();
  const word = useRowWord(graph, recordRef)(node);
  return (
    <span className="meta__said">
      <span className="meta__part">
        <Who node={node} />
      </span>
      {word && <span className={`meta__part${word.warn ? " meta__warn" : ""}`}>{word.text}</span>}
      <time className="meta__part" dateTime={node.at}>
        {wholeDate(node.at, i18n.language)}
      </time>
      <span className="meta__part">
        <Tip text={t("versions.act.copy_link")}>
          <Button className="golink" onPress={onCopy}>
            <span className="vs__code">{node.code ?? node.n}</span>
            <Icon name="copy" size={14} />
          </Button>
        </Tip>
      </span>
    </span>
  );
}

export function Desk(props: Props) {
  const { view, address, slots, panel } = props;
  const versions = useVersions(view, address, panel.clean);
  const { graph } = versions;
  if (graph) return <Opened {...props} versions={versions} graph={graph} />;
  const box = slots.rows ?? slots.card;
  if (!versions.failure || !box) return null;
  return createPortal(<Failed text={versions.failureText()} retry={versions.retry} />, box);
}

function Opened({
  view,
  address: { page, step, base: joinFrom },
  slots,
  column,
  panel,
  phone,
  rows: inSight,
  covered,
  draft,
  toNow,
  versions,
  graph,
  onStand,
  editing,
  onLeave,
}: Props & { versions: ReturnType<typeof useVersions>; graph: VersionGraph }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const { ref } = view;
  const { clean, marks, setMarks } = panel;
  const [rowsOpen, setRowsOpen] = useState(step === "elsewhere");
  const [joining, setJoining] = useState<JoinOf | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  // the list is to have what was typed a moment ago: here it does not wait for its time to undo. Not at once: the
  // editor left for a version ends its text in this very step
  useEffect(() => {
    if (!draft || clean) return;
    const timer = setTimeout(() => {
      if (loadDraft(draft)?.session?.state === "ended") void landOwnSaves(ref).catch(() => undefined);
    }, 0);
    return () => clearTimeout(timer);
  }, [draft, clean, ref]);

  const list = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLButtonElement>(null);
  // the chosen row takes the focus when the history was opened by a press and after a deed, unless something else has it
  const moves = useRef(false);
  // the arrow keys go through the versions without a motion
  const byKeys = useRef(false);
  const { node: chosen, drawn, now } = versions;
  const history = useVersionRows(graph, versions.shown);
  const writes = useRef(editing);
  writes.current = editing;
  /** A step in the history: what is typed goes out first, and a version is chosen from now on. */
  const begin = () => {
    onLeave();
    panel.step();
  };
  const toJoin = (what: JoinOf) => {
    begin();
    setJoining(what);
  };
  const deeds = useDeeds({
    recordRef: ref,
    view,
    graph,
    legacy: versions.legacy,
    onShow: (id) => {
      // one writes by now: the version is not brought under the hand
      if (writes.current) return;
      moves.current = true;
      byKeys.current = false;
      setRowsOpen(false);
      // the rows may have stood without a choice
      panel.step();
      if (id) versions.pick(id);
      else versions.toNow();
    },
    onJoin: toJoin,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a press has opened the panel, or come back to it
  useEffect(() => {
    moves.current = inSight && panel.focus > 0;
  }, [panel.focus]);
  useEffect(() => {
    if (!moves.current || !chosen || joining) return;
    const row = phone && !rowsOpen ? head.current : chosenRow(list.current);
    if (!row) return;
    moves.current = false;
    const at = document.activeElement;
    if (!at || at === document.body || at.closest("[data-head]")) row.focus({ preventScroll: true });
  });
  // the rows of the other crystals open once, when one has come for them
  const elsewhere = useRef(step === "elsewhere");
  useEffect(() => {
    if (list.current) elsewhere.current = false;
  });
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

  const { fold } = panel;
  const ownEsc = phone && inSight && !covered && !joining;
  useEffect(() => {
    if (!ownEsc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (rowsOpen) setRowsOpen(false);
      else fold();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** «Вернуться» of its toast, also after one has left the history. */
  const backTo = (was: JoinOf) => {
    if (here.current) return toJoin(was);
    const base = was.aim.kind === "merge" ? was.aim.base : undefined;
    const search = { view: "versions", at: was.node.id, step: "merge", ...(base && { base }) };
    void navigate({ to: "/atom/$ref", params: { ref: page }, search: search as never });
  };

  // what the page draws in its middle
  const node = drawn?.node;
  const present = !!node && node.id === now?.id;
  const text = drawn?.view;
  const compared = !!node && !!drawn?.base;
  const none = !!node && (!node.has_text || !text);
  const was = marks && text ? drawn?.was : undefined;
  const id = versions.missing ? "none" : node?.id;
  const old = !!id && !present;
  const shows = old || (present && inSight);
  const joins = !!joining;
  useLayoutEffect(() => {
    if (joins) onStand({ id: "", old: false, joins });
    else if (!id || !shows) onStand(null);
    else if (!old) onStand({ id, old, base: was, still: byKeys.current });
    else onStand({ id, old, view: text, base: was, blank: versions.missing || none, still: byKeys.current });
  }, [joins, id, shows, old, text, was, none, versions.missing, onStand]);
  useLayoutEffect(() => () => onStand(null), [onStand]);
  // A question can name this version by its shared id. The page can still be showing the preceding one.
  const shown = graph.wanted && graph.wanted.id === id ? graph.wanted.revision : id;
  useEffect(() => {
    if (!column || !shown || !shows || joins) return;
    column.dataset.shownVersion = shown;
    return () => {
      delete column.dataset.shownVersion;
    };
  }, [column, shown, shows, joins]);
  useLayoutEffect(() => {
    toNow.current = versions.toNow;
  });

  const changes = useChanges(joins ? null : column, {
    step: node && shows ? `${node.id} ${drawn?.base?.id}` : undefined,
    marks,
    covered: phone && rowsOpen,
  });
  const diff = compared && shows && !joins;
  useLetters({
    KeyD: diff ? () => setMarks(!marks) : undefined,
    KeyN: diff && changes.count ? changes.next : undefined,
  });

  const choose = (next: string, keys?: boolean) => {
    if (!keys) setRowsOpen(false);
    if (next === chosen?.id) return;
    byKeys.current = !!keys;
    deeds.forget();
    begin();
    if (next === now?.id) versions.toNow();
    else versions.pick(next);
  };
  /** The rows stand beside the text one writes: it is in the record, or waits beside it, before a deed. */
  const after = (row: MenuRow): MenuRow => ({
    ...row,
    run: () => {
      onLeave();
      row.run?.();
    },
  });
  // A row still offers comparison and its address when its text could not be read.
  const deedsOf = (n: VersionNode) =>
    deeds.deedsOf(n, !n.has_text || (n.id === node?.id && (none || !!drawn?.failed)));
  const menuOf = (n: VersionNode, inList: boolean): MenuRow[] => {
    const { named, rows } = deedsOf(n);
    const { copyLink } = deeds;
    const usual = versions.compared === n.id;
    const compare = {
      id: "compare",
      label: t("versions.act.compare_with"),
      run: () => {
        setRowsOpen(false);
        setMarks(true);
        versions.compare(n.id);
      },
    };
    const groups: MenuRow[][] = [
      inList ? named.map(after) : [],
      rows.map(after),
      inList && usual
        ? [{ id: "usual", label: t("versions.act.compare_usual"), run: () => versions.compare(undefined) }]
        : inList && chosen && n.has_text && n.id !== chosen.id
          ? [compare]
          : [],
      [{ id: "link", label: t("versions.act.copy_link"), run: () => copyLink(n) }],
    ];
    return groups
      .filter((group) => group.length)
      .flatMap((group, i) => group.map((x, j) => (i && !j ? { ...x, apart: true } : x)));
  };

  if (joining)
    return (
      <Joining
        aim={joining.aim}
        title={titleOf(text ?? view, lang)}
        home={view.crystal?.id}
        crystal={joining.crystal}
        onDone={(made, settle) => {
          setJoining(null);
          if (made) deeds.joined(joining, made, settle);
        }}
        onCancel={() => {
          setJoining(null);
          moves.current = true;
        }}
        onBack={() => backTo(joining)}
      />
    );

  const rows = (
    <div ref={list}>
      <VersionList
        graph={graph}
        recordRef={ref}
        chosen={chosen?.id}
        compared={marks ? versions.compared : undefined}
        history={history}
        menu={(n) => menuOf(n, true)}
        onChoose={choose}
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
      <Others graph={graph} recordRef={ref} family={view.versions?.family} elsewhere={elsewhere.current} />
    </div>
  );

  const named = node && old ? deedsOf(node).named : [];
  // others wrote since the proposal began: why it is not simply accepted
  const from =
    node?.proposal && node.can.includes("merge") && !node.can.includes("accept")
      ? baseOf(graph, graph.nodes, node)
      : undefined;
  const counter = diff && changes.count > 0 && (changes.far || changes.at > 0) && <Counter {...changes} />;
  const act = (named.length > 0 || counter) && (
    <>
      {named.length > 0 && <Deeds named={named} />}
      {counter}
    </>
  );
  const pieces: Partial<Record<Place, ReactNode>> = {
    rows: !phone && rows,
    card: phone && (
      <VersionCard
        node={chosen}
        withTime={!!chosen && history.withTime(chosen)}
        present={!!chosen && chosen.id === now?.id}
        open={rowsOpen}
        head={head}
        onOpen={setRowsOpen}
        onBack={fold}
      >
        {rows}
      </VersionCard>
    ),
    tools: node && shows && (
      <>
        {compared && (
          <IconButton
            icon="changes"
            className="vs__changes"
            label={t("versions.changed")}
            aria-pressed={marks}
            onPress={() => setMarks(!marks)}
          />
        )}
        {old && <StepMenu label={t("page.more")} rows={() => menuOf(node, false)} />}
      </>
    ),
    line: node && old && (
      <>
        {!inSight && <Said graph={graph} node={node} recordRef={ref} onCopy={() => deeds.copyLink(node)} />}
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
      </>
    ),
    tail: counter,
    under: deeds.question,
    bar: old ? act : counter,
    blank: versions.missing ? (
      <p className="muted">{t("versions.not_here")}</p>
    ) : drawn?.failed ? (
      <Failed text={t("page.text_failed")} retry={versions.retryText} />
    ) : (
      <p className="muted">{t("versions.no_text")}</p>
    ),
  };
  return (
    <>
      {Object.entries(pieces).map(([place, piece]) => {
        const box = slots[place as Place];
        return box && piece ? createPortal(piece, box, place) : null;
      })}
      <p className="sr-only" role="status">
        {changes.at > 0
          ? t("versions.said_at", { n: changes.at, total: changes.count })
          : diff && marks && t("versions.said", { count: changes.count })}
      </p>
    </>
  );
}
