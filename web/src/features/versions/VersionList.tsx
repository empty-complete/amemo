// The versions of a record as rows (FINAL 6.2, 6.3): who, when, the short code and one word when there is something to
// say. One stop of Tab: the arrows, Home and End go inside and choose at once. What changed no text, and the same
// record in other crystals, stand under two closed lines.
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { Unfold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { type ChangeEvent, eventText, isMerge } from "../changes/event";
import { FamilyRows } from "./FamilyRows";
import { rowsOf, technical } from "./rows";
import { ownLine, visible } from "./tree";
import { useRowWord } from "./useRowWord";
import { Who } from "./Who";
import { shortDate, wholeDate } from "./words";
import "./i18n/load";
import "./versions.css";

type Member = components["schemas"]["FamilyMember"];

/** The rows and the buttons between them, in the order one sees them. */
const buttons = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>("[data-row]")];

export function VersionList({
  graph,
  recordRef,
  chosen,
  base,
  shown,
  menu,
  onChoose,
  onUnfold,
  earlier,
}: {
  /** With the earlier pages read since. */
  graph: VersionGraph;
  recordRef: string;
  chosen: string | undefined;
  /** The version the chosen one is compared with. */
  base: string | undefined;
  /** The versions chosen or unfolded in this visit. */
  shown: ReadonlySet<string>;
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
  const rows = useMemo(() => rowsOf(graph, shown), [graph, shown]);
  const wordOf = useRowWord(graph, recordRef);
  const mine = visible(graph.nodes, ownLine(graph, recordRef)?.head)?.id;
  const seen = rows.flatMap((r) => ("node" in r ? r.node.id : []));
  const first = chosen && seen.includes(chosen) ? chosen : seen[0];
  // the first of the rows that have just come takes the focus of the button that is gone
  const [next, setNext] = useState<string>();
  useEffect(() => {
    if (!next) return;
    list.current?.querySelector<HTMLElement>(`[data-version="${CSS.escape(next)}"]`)?.focus();
    setNext(undefined);
  }, [next]);
  const onKeyDown = (e: KeyboardEvent<HTMLOListElement>) => {
    const all = buttons(e.currentTarget);
    const here = document.activeElement?.closest("li")?.querySelector<HTMLElement>("[data-row]");
    const at = here ? all.indexOf(here) : -1;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const row = all[Math.max(0, Math.min(to, all.length - 1))];
    row?.focus();
    if (row?.dataset.version) onChoose(row.dataset.version, true);
  };
  return (
    <>
      <ol ref={list} className="vs" aria-label={t("versions.list")} onKeyDown={onKeyDown}>
        {rows.map((row) => {
          if ("fold" in row) {
            const ids = row.fold.map((n) => n.id);
            return (
              <li key={`fold ${ids[0]}`}>
                <button
                  type="button"
                  className="morebtn vs__fold"
                  data-row
                  tabIndex={-1}
                  onClick={() => {
                    onUnfold(ids);
                    setNext(ids[0]);
                  }}
                >
                  {t("page.more_n", { count: ids.length })}
                  <Icon name="down" size={14} />
                </button>
              </li>
            );
          }
          const { node } = row;
          const code = node.code ?? String(node.n);
          const word = wordOf(node);
          return (
            <li
              key={node.id}
              className="vs__item"
              onContextMenu={(e) => {
                e.preventDefault();
                e.currentTarget.querySelector<HTMLElement>("[aria-haspopup]")?.click();
              }}
            >
              <button
                type="button"
                className="vs__row"
                data-row
                data-version={node.id}
                aria-current={node.id === chosen ? "true" : undefined}
                tabIndex={node.id === first ? 0 : -1}
                onClick={() => onChoose(node.id)}
              >
                <span className="vs__who">
                  <span>
                    <Who node={node} />
                  </span>
                  {node.id === mine && <span className="vs__now">{t("versions.now")}</span>}
                </span>
                <time dateTime={node.at} data-tip={wholeDate(node.at, lang)}>
                  {shortDate(node.at, lang)}
                </time>
                <span className="vs__what">
                  <span className="vs__code">{code}</span>
                  {word && <span data-warn={word.warn || undefined}>{word.text}</span>}
                </span>
                {node.id === base && (
                  <span className="vs__base" data-tip={t("versions.compared")}>
                    <Icon name="changes" size={14} />
                    <span className="sr-only">{t("versions.compared")}</span>
                  </span>
                )}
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
    if (e.type === "status" && e.status === "auto_verified") return t("versions.other.checked");
    return eventText(e, t, lang, me);
  };
  const other = [
    ...technical(graph).map((n) => ({ id: n.id, at: n.at, text: t("versions.other.update") })),
    ...(history?.events ?? [])
      .filter((e) => e.type !== "revision")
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
