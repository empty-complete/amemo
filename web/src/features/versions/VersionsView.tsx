// The screen «Версии» of a record (/atom/<ref>?view=versions&at=<revision>): on the left the list with the picture —
// dots are revisions, lines are versions, a diamond is a merge, mine is always the first line; on the right what
// the chosen dot differs in from the current version, and at most two actions. On a phone the list and the
// difference are two steps, and Back returns to the list because the dot is in the address. The list is one
// React Aria ListBox: one Tab stop, arrows, Home and End, typing a name; the picture is hidden from screen readers.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { ListBox, ListBoxItem } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import {
  refreshVersions,
  type VersionGraph,
  type VersionNode,
  type VersionUndo,
  versionsApi,
  versionsQ,
} from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { agentName, creditName } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { eventText } from "../changes/event";
import { arriveOwn } from "../record/arrival";
import { SessionLine } from "../record/SessionLine";
import { useTyped } from "../record/typed";
import { landOwnSaves } from "../write/afterOwnSaves";
import { loadDraft } from "../write/drafts";
import { showPage } from "../write/land";
import { FamilyRows } from "./FamilyRows";
import { foldRows } from "./fold";
import { RowPicture, Swatch } from "./Graph";
import { layout, type Row } from "./lanes";
import { legacyGraph, legacyId } from "./legacy";
import { Pane, WholeText } from "./Pane";
import { Who } from "./Who";
import {
  codeOf,
  didWords,
  lineName,
  nodeName,
  personName,
  personSpoken,
  shortDate,
  versionError,
} from "./words";
import "./i18n/load";
import "./versions.css";

type View = components["schemas"]["RecordView"];
const EVENTS_KEY = "amemo.versions.events";
const NARROW = "(max-width: 40rem)";

const hasMedia = () => typeof window !== "undefined" && typeof window.matchMedia === "function";

function useNarrow() {
  const [narrow, setNarrow] = useState(() => hasMedia() && window.matchMedia(NARROW).matches);
  useEffect(() => {
    if (!hasMedia()) return;
    const mq = window.matchMedia(NARROW);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

function readEvents() {
  try {
    return localStorage.getItem(EVENTS_KEY) === "1";
  } catch {
    return false;
  }
}

/** The words of a dot for a screen reader and for typing a name: «Лаборатория 7, текущая. Анна, 21 декабря,
 * 14:02. Новее вашей.» */
export function rowSentence(
  t: (k: string, o?: Record<string, unknown>) => string,
  lang: string,
  graph: VersionGraph,
  node: VersionNode,
  names: Map<string, string>,
): string {
  const line = graph.versions.find((l) => l.id === node.line);
  const name = nodeName(t, node, line);
  const flags = flagWords(t, node, line);
  const head = [name, ...flags].join(", ");
  const who = `${personSpoken(t, node.who, lang)}${didWords(t, node)}, ${shortDate(node.at, lang, true)}`;
  const say: string[] = [];
  if (node.shared) say.push(t("versions.say.shared"));
  if (node.merge) {
    const [a, b] = node.parents.map((p) => names.get(p));
    say.push(a && b ? t("versions.say.merge", { a, b }) : t("versions.say.merge_one"));
  }
  if (node.current && line && line.kind !== "own" && line.state) {
    const s = line.state;
    const key =
      s === "newer"
        ? "newer"
        : s === "mine_newer"
          ? "mine_newer"
          : s === "apart_clean" || s === "apart_same"
            ? "apart"
            : s === "retired"
              ? "retired"
              : null;
    if (key) say.push(t(`versions.say.${key}`));
  }
  return [`${head}.`, `${who}.`, ...say].join(" ");
}

function flagWords(
  t: (k: string) => string,
  n: VersionNode,
  line?: VersionGraph["versions"][number],
): string[] {
  return [
    n.current && t("versions.flag.current"),
    // a record withdrawn in its cloud crystal is seen on its current dot, not only heard
    n.current && line?.retired && t("versions.flag.retired"),
    n.shared && t("versions.flag.shared"),
    n.merge && t("versions.flag.merge"),
    n.sent && t("versions.flag.sent"),
    n.proposal && t("versions.flag.proposal"),
    n.only_yours && t("versions.flag.only_yours"),
    n.kept && t("versions.flag.kept"),
    !n.has_text && t("versions.flag.no_text"),
  ].filter((x): x is string => !!x);
}

export function VersionsView({
  recordRef,
  at,
  atN,
  step,
  base,
}: {
  recordRef: string;
  /** The chosen dot (revision id) from the address. */
  at?: string;
  /** An old link to a revision of the record by its number (?revision=n): the same dot of my line. */
  atN?: number;
  /** «Объединить…» from the strip: the merge step opens at once for the chosen dot. */
  step?: "merge";
  /** The merge opened from the send window: compared from the taken text (base: "taken" in all three calls). */
  base?: "taken";
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const narrow = useNarrow();
  const rec = useQuery(q.record(recordRef));
  // the dot of the address must be in the answer, even when it is old: asked by the address, and again when a
  // second quote names another number
  const [wantedAt, setWantedAt] = useState(() => at ?? (atN ? String(atN) : undefined));
  const graphQ = useQuery(versionsQ.graph(recordRef, wantedAt));
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const legacy = codeOf(graphQ.error) === "not_ready";
  const [events, setEvents] = useState(readEvents);
  const hist = useQuery({ ...q.history(recordRef), enabled: legacy || events });
  const session = useQuery(q.session());
  const me = session.data?.agent;
  const [allLines, setAllLines] = useState(false);
  const [more, setMore] = useState<VersionNode[]>([]);
  const [pageFailure, setPageFailure] = useState("");
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const [paging, setPaging] = useState(false);
  const view: View | undefined = rec.data;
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

  const graph: VersionGraph | undefined = useMemo(() => {
    if (!legacy) return graphQ.data ? { ...graphQ.data, nodes: [...graphQ.data.nodes, ...more] } : undefined;
    if (!view || !hist.data) return undefined;
    return legacyGraph(view, hist.data.events, me, (e) =>
      e.credit ? creditName(e.credit, t) : agentName(e.agent, lang, e.person),
    );
  }, [legacy, graphQ.data, more, view, hist.data, me, t, lang]);

  const rows: Row[] = useMemo(() => {
    if (!graph) return [];
    const keep = new Set([at, graph.wanted?.id].filter((x): x is string => !!x));
    const nodes: Row[] = foldRows(graph.nodes, keep, opened);
    if (!events || !hist.data) return nodes;
    const extra: Row[] = hist.data.events
      .filter((e) => e.type !== "revision")
      .map((e) => ({ kind: "event", id: e.id, at: e.at, text: eventText(e, t, lang, me) }));
    // the events stand between the dots by time, newest first; a fold row stays under its dot
    const when = new Map(graph.nodes.map((n) => [n.id, n.at]));
    const time = (r: Row) =>
      r.kind === "node" ? r.node.at : r.kind === "fold" ? (when.get(r.id) ?? "") : r.at;
    return [...nodes, ...extra].sort(
      (a, b) => time(b).localeCompare(time(a)) || (a.kind === "fold" ? 1 : b.kind === "fold" ? -1 : 0),
    );
  }, [graph, events, hist.data, t, lang, me, at, opened]);

  const maxLanes = allLines ? 99 : narrow ? 3 : 5;
  const L = useMemo(() => (graph ? layout(graph.versions, rows, maxLanes) : null), [graph, rows, maxLanes]);
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of graph?.nodes ?? [])
      m.set(
        n.id,
        nodeName(
          t,
          n,
          graph?.versions.find((l) => l.id === n.line),
        ),
      );
    return m;
  }, [graph, t]);

  // the chosen dot: the address, an old revision number, or what the service shows first (my current one)
  // a revision by number is looked for on the line of the opened record (a cloud record has its own line)
  const recordLine = graph?.versions.find((l) => l.ref === recordRef) ?? graph?.versions[0];
  const fromN =
    atN && graph
      ? ((graph.wanted?.revision === String(atN) ? graph.wanted.id : undefined) ??
        graph.nodes.find((n) => n.line === recordLine?.id && n.n === atN)?.id)
      : undefined;
  const missing =
    !legacy &&
    !!graph &&
    ((graph.wanted?.revision === wantedAt && graph.wanted?.found === false) || (!!atN && !fromN));
  const start =
    at ?? fromN ?? (legacy && atN ? legacyId(atN) : undefined) ?? graph?.shown ?? graph?.nodes[0]?.id;
  const [chosen, setChosen] = useState<string | undefined>(start);
  const [paneAt, setPaneAt] = useState<string | undefined>(start);
  useEffect(() => {
    if (start && !chosen) {
      setChosen(start);
      setPaneAt(start);
    }
  }, [start, chosen]);
  // a second quote of the same record with another number: ask for that dot and choose it anew
  const firstN = useRef(atN);
  useEffect(() => {
    if (!atN || atN === firstN.current) return;
    firstN.current = atN;
    setWantedAt(String(atN));
    setChosen(undefined);
    setPaneAt(undefined);
  }, [atN]);
  // the address leads: Back on a phone, a link from the strip
  useEffect(() => {
    if (at) {
      setChosen(at);
      setPaneAt(at);
    }
  }, [at]);
  // the difference follows the choice after a short pause
  useEffect(() => {
    if (!chosen || chosen === paneAt || narrow) return;
    const id = setTimeout(() => {
      setPaneAt(chosen);
      navigate({
        to: "/atom/$ref",
        params: { ref: recordRef },
        search: { view: "versions", at: chosen } as never,
        replace: true,
      });
    }, 250);
    return () => clearTimeout(id);
  }, [chosen, paneAt, narrow, navigate, recordRef]);

  const [status, setStatus] = useState<{
    text: string;
    undo?: VersionUndo;
  } | null>(null);
  const [undoing, setUndoing] = useState(false);
  // after «Взять эту» the focus goes to the new current dot once it is in the list
  const listRef = useRef<HTMLDivElement>(null);
  const [focusDot, setFocusDot] = useState<string | null>(null);
  useEffect(() => {
    if (!focusDot || !graph?.nodes.some((n) => n.id === focusDot)) return;
    listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusDot)}"]`)?.focus();
    setFocusDot(null);
  }, [focusDot, graph]);
  const paneHeading = useRef<HTMLHeadingElement>(null);
  const toRecord = () => navigate({ to: "/atom/$ref", params: { ref: recordRef }, search: {} as never });

  if (rec.isPending || (graphQ.isPending && !legacy) || (legacy && hist.isPending))
    return <RegionState state="loading" />;
  if (rec.isError || (graphQ.isError && !legacy) || (legacy && hist.isError) || !graph || !L || !view) {
    const err = rec.error ?? (legacy ? hist.error : graphQ.error);
    return (
      <RegionState
        state="error"
        message={versionError(err, t)}
        retry={() => {
          void rec.refetch();
          void graphQ.refetch();
          void hist.refetch();
        }}
      />
    );
  }

  const label = pickText((view.payload as { label?: never }).label, lang) || view.ref;
  // on a phone a revision named by the address (an id or ?revision=n) opens its pane at once
  const phoneAt = at ?? (atN ? fromN : undefined);
  const node = graph.nodes.find((n) => n.id === (narrow ? phoneAt : paneAt));
  const step2 = narrow && !!phoneAt;
  const single = graph.versions.length === 1 && graph.nodes.length <= 1;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !narrow) {
      e.preventDefault();
      if (chosen && chosen !== paneAt) setPaneAt(chosen);
      // the difference renders its heading; move there on the next frame
      requestAnimationFrame(() => paneHeading.current?.focus());
    }
    if (e.key === "Escape") {
      e.preventDefault();
      toRecord();
    }
  };
  const nextCursor = next === undefined ? graph.next : next;

  return (
    <div className="versions" data-step={step2 ? "pane" : "list"}>
      <header className="versions__head">
        <IconButton icon="back" label={t("versions.back")} onPress={toRecord} />
        <h1 className="versions__title">{t("versions.title_of", { label })}</h1>
      </header>
      {/* no version holds what is typed and not saved */}
      <SessionLine
        typed={typed}
        recordRef={recordRef}
        onOpen={() => {
          arriveOwn(recordRef);
          toRecord();
        }}
      />
      <FamilyRows recordRef={recordRef} family={view?.versions?.family} />
      <div className="versions__legend">
        <ul className="vlegend" aria-label={t("versions.title")}>
          {L.lanes.map((lane) => {
            const line = graph.versions.find((l) => l.id === lane.line);
            const off =
              line?.connection === "stopped"
                ? t("versions.as_of", { date: shortDate(line.synced_at, lang) })
                : line?.connection === "disconnected"
                  ? t("versions.disconnected", { date: shortDate(line.synced_at, lang) })
                  : "";
            return (
              <li key={lane.line}>
                <Swatch lane={lane} />
                <span>{lineName(t, line)}</span>
                {off && <span className="vlegend__off">{off}</span>}
              </li>
            );
          })}
        </ul>
        {(L.hidden.length > 0 || allLines) && (
          <button type="button" className="linkbtn" onClick={() => setAllLines((x) => !x)}>
            {allLines ? t("versions.fewer_lines") : t("versions.more_lines", { count: L.hidden.length })}
          </button>
        )}
        <Check
          checked={events}
          onChange={(on) => {
            setEvents(on);
            try {
              localStorage.setItem(EVENTS_KEY, on ? "1" : "0");
            } catch {
              // a private window: the choice lives until the page is closed
            }
          }}
        >
          {t("versions.events")}
        </Check>
      </div>
      {graph.server === "old" && <p className="versions__note">{t("versions.old_server")}</p>}
      {graph.shortened && <p className="versions__note">{t("versions.shortened")}</p>}
      {missing && (
        <p className="versions__note" role="status">
          {t("versions.not_here")}
        </p>
      )}
      <div className="versions__body">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: Enter and Esc of the list, which keeps its own keys */}
        <div className="vlist-wrap" ref={listRef} onKeyDown={onKey}>
          <ListBox
            aria-label={t("versions.list")}
            className="vlist"
            selectionMode="single"
            disallowEmptySelection
            // on a phone the list has no choice of its own: a tap on any dot, the last one too, opens it
            selectedKeys={narrow && !at ? [] : chosen ? [chosen] : []}
            disabledKeys={L.rows.flatMap((r) => (r.kind === "event" ? [`ev:${r.id}`] : []))}
            onSelectionChange={(keys) => {
              const id = [...keys][0];
              if (typeof id !== "string") return;
              // «ещё N» opens its run; the choice stays where it was
              if (id.startsWith("fold:")) {
                setOpened((x) => new Set(x).add(id.slice(5)));
                return;
              }
              setChosen(id);
              if (narrow)
                navigate({
                  to: "/atom/$ref",
                  params: { ref: recordRef },
                  search: { view: "versions", at: id } as never,
                });
            }}
          >
            {L.rows.map((r, i) => {
              const g = L.graph[i];
              if (!g) return null;
              if (r.kind === "fold")
                return (
                  <ListBoxItem
                    key={`fold:${r.id}`}
                    id={`fold:${r.id}`}
                    textValue={t("versions.folded", { count: r.count })}
                    className="vrow vrow--fold"
                  >
                    <RowPicture g={g} lanes={L.lanes} width={L.width} />
                    <span className="vrow__text">
                      <span className="vrow__fold">{t("versions.folded", { count: r.count })}</span>
                    </span>
                  </ListBoxItem>
                );
              if (r.kind === "event")
                return (
                  <ListBoxItem
                    key={`ev:${r.id}`}
                    id={`ev:${r.id}`}
                    textValue={r.text}
                    className="vrow vrow--event"
                  >
                    <RowPicture g={g} lanes={L.lanes} width={L.width} />
                    <span className="vrow__text">
                      <span className="vrow__event">{r.text}</span>
                      <time className="vrow__meta" dateTime={r.at}>
                        {shortDate(r.at, lang, true)}
                      </time>
                    </span>
                  </ListBoxItem>
                );
              const n = r.node;
              const line = graph.versions.find((l) => l.id === n.line);
              const flags = flagWords(t, n, line);
              const sentence = rowSentence(t, lang, graph, n, names);
              return (
                <ListBoxItem
                  key={n.id}
                  id={n.id}
                  textValue={nodeName(t, n, line)}
                  aria-label={sentence}
                  className="vrow"
                  data-current={n.current || undefined}
                >
                  <RowPicture g={g} lanes={L.lanes} width={L.width} />
                  <span className="vrow__text">
                    <span className="vrow__name">
                      {nodeName(t, n, line)}
                      {flags.map((f) => (
                        <span key={f} className="vrow__flag">
                          {f}
                        </span>
                      ))}
                    </span>
                    <span className="vrow__meta">
                      {n.together ? (
                        t(n.together.with.length ? "versions.with" : "versions.with_others", {
                          who: personName(t, n.who),
                          names: n.together.with.join(", "),
                        })
                      ) : (
                        <Who who={n.who} />
                      )}
                      {didWords(t, n)}, {shortDate(n.at, lang)}
                    </span>
                  </span>
                </ListBoxItem>
              );
            })}
          </ListBox>
          {nextCursor && !legacy && (
            <button
              type="button"
              className="linkbtn vlist__more"
              disabled={paging}
              onClick={async () => {
                setPaging(true);
                try {
                  const page = await versionsApi.page(recordRef, nextCursor);
                  setMore((x) => [...x, ...page.nodes]);
                  setNext(page.next);
                  setPageFailure("");
                } catch (e) {
                  setPageFailure(versionError(e, t));
                } finally {
                  setPaging(false);
                }
              }}
            >
              {t("versions.more_nodes")}
            </button>
          )}
          {pageFailure && (
            <p className="crymerge__error" role="alert">
              {pageFailure}
            </p>
          )}
        </div>
        <div className="vpane">
          {single ? (
            <>
              {/* a quoted revision of a record written once is still read as a whole text */}
              {(at || atN) && graph.nodes[0] && <WholeText recordRef={recordRef} n={graph.nodes[0].n} open />}
              <p className="muted vpane__empty">{t("versions.single")}</p>
            </>
          ) : node ? (
            <Pane
              key={node.id}
              recordRef={recordRef}
              view={view}
              graph={graph}
              node={node}
              legacy={legacy}
              narrow={narrow}
              headingRef={paneHeading}
              initialStep={step === "merge" && node.id === at ? "merge" : undefined}
              base={step === "merge" && node.id === at ? base : undefined}
              onBack={() => {
                // Esc in the difference returns to the dot
                const option = listRef.current?.querySelector<HTMLElement>(
                  '[role="option"][aria-selected="true"]',
                );
                // «К списку» stays on the screen «Версии», whatever came before it
                if (narrow)
                  navigate({
                    to: "/atom/$ref",
                    params: { ref: recordRef },
                    search: { view: "versions" } as never,
                    replace: true,
                  });
                else option?.focus();
              }}
              onMoved={(done) => {
                setMore([]);
                setNext(undefined);
                void qc.invalidateQueries({ queryKey: ["versions", recordRef] });
                if (done) setStatus({ text: done.text, undo: done.undo });
                if (done?.id) {
                  setChosen(done.id);
                  setPaneAt(done.id);
                  setFocusDot(done.id);
                }
              }}
            />
          ) : (
            <p className="muted vpane__empty">{t("versions.pick")}</p>
          )}
          {status && (
            <p className="recsync__status vpane__done" role="status">
              {status.text}
              {status.undo && (
                <button
                  type="button"
                  className="linkbtn"
                  disabled={undoing}
                  onClick={async () => {
                    const by = status.undo;
                    if (!by) return;
                    setUndoing(true);
                    try {
                      const r = await versionsApi.undo(by);
                      setStatus({
                        text: r.skipped
                          ? t("versions.done.undone_skipped", { count: r.skipped })
                          : t("versions.done.undone"),
                      });
                    } catch (e) {
                      setStatus({ text: versionError(e, t) });
                    } finally {
                      setUndoing(false);
                      refreshVersions(qc, recordRef);
                    }
                  }}
                >
                  {t("versions.act.undo")}
                </button>
              )}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
