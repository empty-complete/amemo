// The history of a record as rows (FINAL 6.2, 6.3): who and when, what there is to say and the short code, and at their
// left the thin line that says which text came from which. One stop of Tab: the arrows, Home and End go inside and
// choose at once. What changed no text, and the same record in other crystals, stand under two closed lines.
import { useQuery } from "@tanstack/react-query";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { watchHolds } from "../../app/shell/hold";
import { Unfold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { Why } from "../../ui/Why";
import { type ChangeEvent, eventText, isMerge, visibleEvent } from "../changes/event";
import { FamilyRows } from "./FamilyRows";
import { rowsOf, technical } from "./rows";
import { ownLine, visible } from "./tree";
import { useRowWord } from "./useRowWord";
import { Who } from "./Who";
import { lanesOf, type Way, wayOf } from "./way";
import { shortDate, wholeDate } from "./words";
import "../record/i18n/load";
import "./i18n/load";
import "./versions.css";

type Member = components["schemas"]["FamilyMember"];

const dayOf = (node: VersionNode) => new Date(node.at).toDateString();

/** The card and its rows count the same local days, including «Ещё» but not «Другие изменения». */
export function useVersionRows(graph: VersionGraph, shown: ReadonlySet<string>) {
  const rows = useMemo(() => rowsOf(graph, shown), [graph, shown]);
  const days = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const nodes = "fold" in row ? row.fold : [row.node];
      for (const node of nodes) {
        const day = dayOf(node);
        counts.set(day, (counts.get(day) ?? 0) + 1);
      }
    }
    return counts;
  }, [rows]);
  return { rows, withTime: (node: VersionNode) => (days.get(dayOf(node)) ?? 0) > 1 };
}

/** Into sight, and no further than that. */
export function nearest(row: HTMLElement | null | undefined) {
  row?.focus({ preventScroll: true });
  row?.scrollIntoView?.({ block: "nearest" });
}

/** The line at the rows: it is drawn over the heights they have. */
function useWay(list: RefObject<HTMLOListElement | null>, graph: VersionGraph, lane: Map<string, number>) {
  const [way, setWay] = useState<Way | null>(null);
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    const measure = () => {
      const rows = [...box.querySelectorAll<HTMLElement>(":scope > li[data-of]")];
      const at = rows.map((li) => ({ id: li.dataset.of ?? "", y: li.offsetTop + li.offsetHeight / 2 }));
      setWay(wayOf(graph.nodes, lane, at));
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box);
    return () => seen.disconnect();
  }, [list, graph, lane]);
  return way;
}

export function VersionList({
  graph,
  recordRef,
  chosen,
  compared,
  history,
  menu,
  onChoose,
  onUnfold,
  earlier,
}: {
  /** With the earlier pages read since. */
  graph: VersionGraph;
  recordRef: string;
  /** None: the rows only stand there. */
  chosen: string | undefined;
  /** «Сравнить с этой» was pressed on it. */
  compared: string | undefined;
  history: ReturnType<typeof useVersionRows>;
  menu: (node: VersionNode) => readonly MenuRow[];
  /** keys: the arrows are going through the list. */
  onChoose: (id: string, keys?: boolean) => void;
  onUnfold: (ids: readonly string[]) => void;
  /** «Показать раньше», when the answer of the service has an end. */
  earlier?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const list = useRef<HTMLOListElement>(null);
  const { rows, withTime } = history;
  const { lane, words } = useMemo(() => {
    const nodes = rows.flatMap((row) => ("node" in row ? row.node : []));
    return lanesOf(graph, recordRef, nodes);
  }, [graph, recordRef, rows]);
  const way = useWay(list, graph, lane);
  const wordOf = useRowWord(graph, recordRef);
  const mine = visible(graph.nodes, ownLine(graph, recordRef)?.head)?.id;
  const place = (id: string | undefined) => rows.findIndex((row) => "node" in row && row.node.id === id);
  const stop = [chosen, mine].find((id) => id && place(id) >= 0);
  const first = stop ?? rows.flatMap((row) => ("node" in row ? row.node.id : []))[0];

  useEffect(() => (list.current ? watchHolds(list.current) : undefined), []);
  const rowOf = (id: string) =>
    list.current?.querySelector<HTMLElement>(`[data-version="${CSS.escape(id)}"]`);
  // the list opens with the chosen row in the middle of its place, and only that place scrolls
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it comes
  useLayoutEffect(() => {
    const row = chosen && rowOf(chosen);
    const box = list.current?.closest(".beside__in, .vcard__in");
    if (!row || !box) return;
    const from = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop += from - (box.clientHeight - row.clientHeight) / 2;
  }, []);
  // the version of a run that has just opened takes the focus of the button that is gone
  const [next, setNext] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: when it has come
  useEffect(() => {
    if (!next) return;
    nearest(rowOf(next));
    setNext(undefined);
  }, [next]);
  /** One run opens and no other, and the choice goes to the version one comes to first. */
  const unfold = (index: number, below: boolean) => {
    const row = rows[index];
    const ids = row && "fold" in row ? row.fold.map((n) => n.id) : [];
    const to = below ? ids.at(-1) : ids[0];
    if (!to) return;
    onUnfold(ids);
    onChoose(to, true);
    setNext(to);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLOListElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
    const here = document.activeElement?.closest("li")?.querySelector<HTMLElement>("[data-row]");
    const at = here ? all.indexOf(here) : -1;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const row = all[Math.max(0, Math.min(to, all.length - 1))];
    if (!row) return;
    const { version, row: index } = row.dataset;
    if (!version) return unfold(Number(index), to < at || e.key === "End");
    nearest(row);
    onChoose(version, true);
  };
  return (
    <>
      <div className="vs__box" style={{ "--gx": `${words}px` } as CSSProperties}>
        <ol ref={list} className="vs" aria-label={t("versions.list")} onKeyDown={onKeyDown}>
          {rows.map((row, i) => {
            if ("fold" in row)
              return (
                <li key={`fold ${row.fold[0]?.id}`}>
                  <button
                    type="button"
                    className="morebtn vs__fold"
                    data-row={i}
                    tabIndex={-1}
                    onClick={() => unfold(i, place(chosen) > i)}
                  >
                    {t("page.more_n", { count: row.fold.length })}
                    <Icon name="down" size={14} />
                  </button>
                </li>
              );
            const { node } = row;
            const code = node.code ?? String(node.n);
            const said = wordOf(node);
            // it stands alone: where the text of today came from the line shows
            const word = node.id === mine && !said?.warn ? { text: t("versions.now"), warn: false } : said;
            return (
              <li
                key={node.id}
                className="vs__item"
                data-of={node.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.currentTarget.querySelector<HTMLElement>("[aria-haspopup]")?.click();
                }}
              >
                <button
                  type="button"
                  className="vs__row"
                  data-row={i}
                  data-version={node.id}
                  aria-current={node.id === chosen ? "true" : undefined}
                  tabIndex={node.id === first ? 0 : -1}
                  onClick={() => onChoose(node.id)}
                >
                  <span className="vs__when">
                    <span className="vs__who">
                      <Who node={node} />
                    </span>
                    <time dateTime={node.at} data-tip={wholeDate(node.at, lang)}>
                      {shortDate(node.at, lang, withTime(node))}
                    </time>
                  </span>
                  {node.sign?.state === "bad" ? (
                    <Why words={t("page.signature")} text={t("versions.after_sign")} warn inside />
                  ) : (
                    <span className="vs__what" data-warn={word?.warn || undefined} data-tip="">
                      {word?.text}
                    </span>
                  )}
                  <span className="vs__code">
                    {node.id === compared && (
                      <span role="img" aria-label={t("versions.compared")} data-tip={t("versions.compared")}>
                        <Icon name="changes" size={14} />
                      </span>
                    )}
                    {code}
                  </span>
                </button>
                <StepMenu
                  aside
                  className="vs__menu"
                  label={t("versions.menu_of", { code })}
                  rows={() => menu(node)}
                />
              </li>
            );
          })}
        </ol>
        {way && (
          <svg className="vs__way" width={way.width} aria-hidden="true">
            <path d={way.d} />
            {way.points.map(({ id, x, y }) => (
              <circle
                key={id}
                cx={x}
                cy={y}
                r={id === chosen ? 4.5 : 2.5}
                data-on={id === chosen || undefined}
              />
            ))}
          </svg>
        )}
      </div>
      {earlier}
      {graph.shortened && <p className="muted vs__note">{t("versions.shortened")}</p>}
    </>
  );
}

/** «Другие изменения 5 ⌄». asked: one came for it, so it is open and has the focus. */
function Closed({
  name,
  count,
  asked = false,
  children,
}: {
  name: string;
  count: number;
  asked?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const line = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(asked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the versions open
  useEffect(() => {
    if (asked) line.current?.focus();
  }, []);
  if (!count) return null;
  return (
    <div className="vs__other">
      <button
        ref={line}
        type="button"
        className="morebtn vs__fold"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {name} {count}
        <Icon name="down" size={14} className="turns" />
      </button>
      <Unfold open={open} id={id}>
        {children}
      </Unfold>
    </div>
  );
}

/** What changed no text of the record, and the same record in other crystals. */
export function Others({
  graph,
  recordRef,
  family,
  elsewhere,
}: {
  graph: VersionGraph;
  recordRef: string;
  family: Member[] | undefined;
  /** The grey line spoke of a text in another crystal: its rows are open at once. */
  elsewhere?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const me = useQuery(q.session()).data?.agent;
  const history = useQuery(q.history(recordRef)).data;
  const links = useQuery(q.links(recordRef)).data;
  const said = (e: ChangeEvent): string => {
    if (isMerge(e)) return eventText(e, t, lang, me);
    const name = links?.find((l) => l.id === e.id)?.other.label;
    if (e.type === "link_created")
      return name ? t("versions.other.link_to", { name }) : t("versions.other.link");
    if (e.type === "link_retired") return t("versions.other.unlink");
    if (e.type === "folder")
      return e.to
        ? t("versions.other.moved", { folder: e.to.split("/").pop() })
        : t("versions.other.unfiled");
    return eventText(e, t, lang, me);
  };
  const other = [
    ...technical(graph).map((n) => ({ id: n.id, at: n.at, text: t("versions.other.update") })),
    ...(history?.events ?? [])
      .filter((e) => e.type !== "revision" && visibleEvent(e))
      .map((e) => ({ id: `${e.type} ${e.id}`, at: e.at, text: said(e) })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <>
      <Closed name={t("versions.others_line")} count={other.length}>
        <ul className="vs__events">
          {other.map((x) => (
            <li key={x.id}>
              <span>{x.text}</span>
              <time dateTime={x.at} data-tip={wholeDate(x.at, lang)}>
                {shortDate(x.at, lang)}
              </time>
            </li>
          ))}
        </ul>
      </Closed>
      <Closed name={t("versions.elsewhere")} count={family?.length ?? 0} asked={elsewhere}>
        <FamilyRows recordRef={recordRef} family={family} />
      </Closed>
    </>
  );
}
