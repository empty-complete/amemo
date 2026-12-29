// Links and mentions of a record (FINAL 4): up to five are rows «relation – title – value», more are closed lines, the
// largest first. Each record stands once (grouping.ts). A closed line mounts no row and asks nothing.
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { openBeside } from "../../app/tabs/deeds";
import { usePageMemory } from "../../app/tabs/memory";
import { recordMark } from "../../app/tabs/names";
import { Unfold } from "../../ui/Fold";
import { formatValue } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { Swap } from "../../ui/motion/Swap";
import { fadeIn } from "../../ui/motion/slide";
import { RowGrid } from "../../ui/RowGrid";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { drawTitle } from "../../ui/textMarks";
import { useFamily } from "../../ui/useFamily";
import { useKindVocab } from "../crystals/kindVocab";
import { LinkEvidence } from "../linkreview/LinkEvidence";
import { useUnlink } from "../linkreview/unlink";
import { kindLabel, recordPath } from "../records/RecordLinks";
import type { Draft } from "../write/proposal";
import { copyText } from "./copyText";
import { type DerivedDialog, DerivedWindows, useUndoSplit } from "./Derived";
import { Failed } from "./Failed";
import { type Line, mentionRows, type Row, sorted, unsaid } from "./grouping";
import { LineFold } from "./LineFold";
import { NearRows, useNear } from "./Near";
import { PickRecord } from "./PickRecord";
import { titleOf } from "./RecordBody";
import { AddTie, TieButton, type TieEdit, useFresh, useTieEdit, type Writing } from "./Ties";
import { type Links, type Summary, useGroups } from "./useGroups";
import { unwritten, useTie } from "./useTie";
import "./i18n/load";

type View = components["schemas"]["RecordView"];

/** An open line: so many rows first, so many more at a press, and the field «Найти» over so many. */
const FIRST = 8;
const MORE = 50;
const FIND = 20;

type Here = { view: View; links: Links; canTie: boolean; edit?: TieEdit };

/** Rows of a line. wanted: they are on the page; all: every one of them (the field has words); upto: so many. */
function useRows(ref: string, line: Line, links: Links, wanted: { on: boolean; all: boolean; upto: number }) {
  const { i18n } = useTranslation();
  const have = links.first.filter((r) => line.asks.includes(r.kind_or_class));
  const missing = line.count - line.rows.length;
  const near = mentionRows(have, links.stands);
  const ask = wanted.on && missing > near.length;
  const pages = useInfiniteQuery({ ...q.mentionPages(ref, line.asks), enabled: ask });
  const items: readonly Summary[] = ask ? (pages.data?.pages.flatMap((p) => p.items) ?? []) : have;
  const more = ask && pages.hasNextPage;
  const last = items.at(-1)?.recorded_at.slice(0, 10) ?? "";
  // a later page may hold records of the day this one ends with: their order is not known yet
  const known = [...line.rows, ...mentionRows(items, links.stands)].filter(
    (r) => !more || r.at.slice(0, 10) > last,
  );
  const rows = sorted(known, line.parts, i18n.language);
  const next = more && !pages.isFetching && !pages.isError && (wanted.all || rows.length < wanted.upto);
  const { fetchNextPage, refetch } = pages;
  useEffect(() => {
    if (next) void fetchNextPage();
  }, [next, fetchNextPage]);
  // every row is here: one that stands in the grey line or as a value is not among them, whatever the service counted
  const total = wanted.on && !more && !(ask && !pages.data) ? rows.length : line.count;
  return { rows, total, waits: ask && (pages.isFetching || next), failed: ask && pages.isError, refetch };
}

/** «⋯» of a row: the same for the rows of a line and for the few links of a small record. */
export function useRowMenu(view: View) {
  const { t, i18n } = useTranslation();
  const { ref } = view;
  const router = useRouter();
  const unlink = useUnlink(ref);
  const family = useFamily();
  return (row: Row): readonly MenuRow[] => {
    const link = row.link && !unwritten(row.link) ? row.link : undefined;
    const off = unlink(link);
    const open = () => {
      const { publicHref } = router.buildLocation(recordPath(row.ref) as never);
      openBeside(publicHref, { name: row.label, mark: recordMark(row.kind, family(row.kind)) });
    };
    return [
      { id: "tab", label: t("page.open_tab"), run: open },
      { id: "copy", label: t("page.copy_link"), run: () => void copyText(row.ref, t("page.link_copied")) },
      ...(link
        ? [
            {
              id: "why",
              label: t("page.why"),
              apart: true,
              step: () => <LinkEvidence recordRef={ref} name={titleOf(view, i18n.language)} link={link} />,
            },
          ]
        : []),
      ...(off ? [{ id: "off", label: t("page.unlink"), run: off }] : []),
    ];
  };
}

/** The relation a new row of a line gets: that of the line, from the same end. */
function relOf(line: Line): [rel: string, incoming: boolean] {
  const link = line.rows.find((r) => r.link)?.link;
  if (line.key === "related") return ["see_also", false];
  if (line.key.startsWith("kind:") || !link) return ["about", true];
  return [link.rel, link.direction === "in"];
}

function useLineMenu({ view, canTie }: Here, onDialog: (d: DerivedDialog) => void) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const tie = useTie(view);
  const derived = useQuery({ ...q.derived(view.ref), enabled: false });
  const undoSplit = useUndoSplit(view.ref);
  const { ref } = view;
  return (line: Line): readonly MenuRow[] => {
    const [rel, incoming] = relOf(line);
    const d = derived.data;
    const own = line.parts && d?.can_edit ? d : undefined;
    const without = new Set([ref, ...line.rows.map((r) => r.ref)]);
    return [
      // the list has the chip «О чём»: it holds the records that name this one, and no links
      ...(line.asks.length
        ? [
            {
              id: "list",
              label: t("page.open_list"),
              run: () => void navigate({ to: "/records", search: { about: ref, kind: line.asks } }),
            },
          ]
        : []),
      ...(canTie
        ? [
            {
              id: "tie",
              label: t("page.link_to"),
              step: (close: () => void) => (
                <PickRecord
                  kinds={line.kinds}
                  without={without}
                  crystal={view.crystal?.id}
                  onPick={(other) => {
                    close();
                    tie(other, rel, incoming);
                  }}
                />
              ),
            },
          ]
        : []),
      ...(own
        ? [
            { id: "split", label: t("page.split"), apart: true, run: () => onDialog("split") },
            { id: "group", label: t("page.group"), run: () => onDialog("group") },
            ...own.as_parent
              .filter((op) => op.state === "applied")
              .map((op) => ({
                id: op.op_id,
                label: t("derived.undo"),
                run: () => void undoSplit(op, own.labels),
              })),
          ]
        : []),
      ...(line.parts
        ? (d?.molecules ?? []).map((m, i) => ({
            id: m.id,
            label: m.name,
            apart: i === 0,
            run: () => onDialog({ group: m.id }),
          }))
        : []),
    ];
  };
}

/** A link taken away in writing stays in its place until the end of it. */
const struck = (text: ReactNode, gone: boolean | undefined) => (gone ? <del>{text}</del> : text);

/** The letters one looks for, marked in a title. A long title is cut from its left, so that they are seen. */
function Marked({ title, words, lang }: { title: string; words: string; lang: string }) {
  const at = title.toLocaleLowerCase(lang).indexOf(words.toLocaleLowerCase(lang));
  const shown = drawTitle(title);
  if (at < 0 || !words) return shown;
  const from = at > 48 ? title.indexOf(" ", at - 32) + 1 : 0;
  return (
    <>
      {from > 0 && "…"}
      {shown.slice(from, at)}
      <mark>{shown.slice(at, at + words.length)}</mark>
      {shown.slice(at + words.length)}
    </>
  );
}

function ClosedLine({
  here,
  line,
  menu,
}: {
  here: Here;
  line: Line;
  menu: (line: Line) => readonly MenuRow[];
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { view, links, canTie, edit } = here;
  const id = useId();
  const [open, setOpen] = usePageMemory(`record.open.${line.key}`, false);
  const [shown, setShown] = usePageMemory(`record.rows.${line.key}`, FIRST);
  const [words, setWords] = usePageMemory(`record.find.${line.key}`, "");
  const kinds = useKindVocab(view.crystal?.id);
  const rowMenu = useRowMenu(view);
  const needle = open ? words.trim() : "";
  const { rows, total, waits, failed, refetch } = useRows(view.ref, line, links, {
    on: open,
    all: !!needle,
    upto: shown,
  });
  const hits = useMemo(() => {
    const low = needle.toLocaleLowerCase(lang);
    return low ? rows.filter((r) => r.label.toLocaleLowerCase(lang).includes(low)) : rows;
  }, [rows, needle, lang]);
  const fresh = hits.findIndex((r) => r.ref === edit?.fresh);
  const seen = hits.slice(0, Math.max(shown, fresh + 1));
  const left = (needle ? hits.length : total) - seen.length;
  const count = edit ? total - line.count + edit.left(line) : total;
  const list = useRef<HTMLDivElement>(null);
  const holds = line.rows.some((r) => r.ref === edit?.fresh);
  useEffect(() => {
    if (holds) setOpen(true);
  }, [holds, setOpen]);
  useFresh(list, edit?.fresh, open && fresh >= 0);
  const focus = useRef<number | null>(null);
  useEffect(() => {
    if (focus.current === null || seen.length <= focus.current) return;
    const drawn = [...(list.current?.querySelectorAll<HTMLElement>(".rowgrid__row") ?? [])];
    drawn[focus.current]?.querySelector<HTMLElement>(".rowgrid__open")?.focus();
    focus.current = null;
  }, [seen.length]);
  return (
    <section className="line" data-open={open || undefined}>
      <div className="line__top">
        <h2>
          <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            <span className="line__word">{line.word}</span>{" "}
            <span className="line__n">
              <Swap>{needle ? t("page.found", { n: hits.length, total }) : count}</Swap>
            </span>
            {line.tags.length > 0 && <span className="line__tags">{line.tags.join(", ")}</span>}
            <Icon name="down" size={14} className="turns" />
          </button>
        </h2>
        {open && !edit && <StepMenu className="line__menu" label={t("page.menu")} rows={() => menu(line)} />}
      </div>
      <Unfold open={open} id={id}>
        {line.count > FIND && (
          <input
            type="text"
            className="fld line__find"
            aria-label={t("page.find")}
            placeholder={t("page.find")}
            value={words}
            onChange={(e) => {
              setWords(e.target.value);
              setShown(FIRST);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !words) return;
              e.stopPropagation();
              setWords("");
            }}
          />
        )}
        <div ref={list}>
          <RowGrid
            links
            aria-label={line.word}
            rows={seen.map((row) => ({
              id: row.ref,
              title: row.label,
              heading: struck(<Marked title={row.label} words={needle} lang={lang} />, edit?.gone(row)),
              value: row.value && formatValue(row.value, lang),
              kind:
                line.kinds.length > 1 && row.kind
                  ? { code: row.kind, word: kindLabel(kinds.data, row.kind, lang) }
                  : undefined,
              row,
            }))}
            wait={waits && !seen.length ? Math.min(FIRST, line.count) : 0}
            typed={!!needle}
            open={({ row }, props) => <Link {...recordPath(row.ref)} {...props} />}
            menu={
              edit ? undefined : ({ row }) => <StepMenu label={t("page.menu")} rows={() => rowMenu(row)} />
            }
            after={edit && canTie ? ({ row }) => <TieButton edit={edit} row={row} /> : undefined}
          />
        </div>
        {failed && <Failed retry={() => void refetch()} />}
        {!!needle && !hits.length && !waits && <p className="muted">{t("page.found_none")}</p>}
        {left > 0 && !failed && (
          <button
            type="button"
            className="morebtn"
            disabled={waits}
            onClick={() => {
              focus.current = seen.length;
              setShown(seen.length + MORE);
            }}
          >
            {t("page.more_n", { count: left })}
            <Icon name="down" size={14} />
          </button>
        )}
      </Unfold>
    </section>
  );
}

/** Up to five links: their relation once, then a row for each. */
function FewRows({ here, line, menu }: { here: Here; line: Line; menu: (line: Line) => readonly MenuRow[] }) {
  const { t, i18n } = useTranslation();
  const { view, links, canTie, edit } = here;
  const rowMenu = useRowMenu(view);
  const { rows, failed, refetch } = useRows(view.ref, line, links, { on: true, all: true, upto: FIRST });
  const box = useRef<HTMLDivElement>(null);
  const holds = rows.some((r) => r.ref === edit?.fresh);
  useFresh(box, edit?.fresh, holds);
  return (
    <div ref={box} className="facts__row facts__row--links">
      <dt>
        {line.word}
        {line.parts && !edit && (
          <StepMenu className="facts__menu" label={t("page.menu")} rows={() => menu(line)} />
        )}
      </dt>
      {rows.map((row) => (
        <dd key={row.ref} data-row={row.ref}>
          <Link {...recordPath(row.ref)}>{struck(drawTitle(row.label), edit?.gone(row))}</Link>
          {row.value && <span className="facts__value">{formatValue(row.value, i18n.language)}</span>}
          {edit ? (
            canTie && <TieButton edit={edit} row={row} />
          ) : (
            <StepMenu className="facts__menu" label={t("page.menu")} rows={() => rowMenu(row)} />
          )}
        </dd>
      ))}
      {failed && (
        <dd>
          <Failed retry={() => void refetch()} />
        </dd>
      )}
    </div>
  );
}

/** «Заметки 4, вопросы 3, методики 2 ⌄»: the lines that are not among the first five. */
function RestLine({
  edit,
  lines,
  children,
}: {
  edit?: TieEdit;
  lines: readonly Line[];
  children: ReactNode;
}) {
  const { i18n } = useTranslation();
  const [open, setOpen] = usePageMemory("record.open.rest", false);
  const holds = lines.some((line) => line.rows.some((r) => r.ref === edit?.fresh));
  useEffect(() => {
    if (holds) setOpen(true);
  }, [holds, setOpen]);
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (!open || !pressed.current) return;
    box.current?.querySelector<HTMLElement>("h2 > button")?.focus();
    fadeIn(box.current, 200);
  }, [open]);
  if (open) return <div ref={box}>{children}</div>;
  const low = (word: string) => word.charAt(0).toLocaleLowerCase(i18n.language) + word.slice(1);
  const show = () => {
    pressed.current = true;
    setOpen(true);
  };
  return (
    <section className="line">
      <div className="line__top">
        <h2>
          <button type="button" aria-expanded={false} onClick={show}>
            {lines.map((line, i) => (
              <span key={line.key}>
                <span className="line__word">{i ? low(line.word) : line.word}</span>{" "}
                <span className="line__n">
                  <Swap>{edit?.left(line) ?? line.count}</Swap>
                </span>
                {i < lines.length - 1 && ", "}
              </span>
            ))}
            <Icon name="down" size={14} className="turns" />
          </button>
        </h2>
      </div>
    </section>
  );
}

/** «Похожие 3 ⌄»: only of a record without links; after the first «Связать» it stays for this visit. */
function NearLine({ view, canTie, onTie }: { view: View; canTie: boolean; onTie: () => void }) {
  const { t } = useTranslation();
  const near = useNear(view);
  if (!near.rows.length) return null;
  return (
    <LineFold name="near" word={t("page.similar")} count={near.rows.length}>
      <NearRows view={view} near={near} canTie={canTie} onTie={onTie} />
    </LineFold>
  );
}

export function Groups({
  view,
  place,
  values,
  canTie,
  typed,
  told,
  writing,
}: {
  view: View;
  /** The thing in the grey line. */
  place?: string;
  /** The records the values of this one stand in; absent while they are asked. */
  values?: readonly string[];
  canTie: boolean;
  /** In reading: the text over the record that is not in it yet, with its links. */
  typed?: Draft | null;
  /** In reading: the record that replaced this one, when the grey line says it. */
  told?: string;
  /** Its editor is open: the links are written with the text. */
  writing?: Writing;
}) {
  const links = useGroups(view, place, values, writing ? writing.draft : typed, !!writing);
  const edit = useTieEdit(view, writing);
  const [dialog, setDialog] = useState<DerivedDialog>(null);
  const [tied, setTied] = useState(false);
  const here: Here = { view, links, canTie, edit };
  const menu = useLineMenu(here, setDialog);
  const { state, shape } = links;
  const lines = unsaid(shape.lines, told);
  const more = unsaid(shape.rest, told);
  if (state === "failed") return <Failed retry={links.retry} />;
  if (state === "wait") return null;
  return (
    <div className="links" data-writing={edit ? "" : undefined}>
      {shape.few && shape.total > 0 && (
        <dl className="facts">
          {lines.map((line) => (
            <FewRows key={line.key} here={here} line={line} menu={menu} />
          ))}
        </dl>
      )}
      {!edit && (!shape.total || tied) && (
        <NearLine view={view} canTie={canTie} onTie={() => setTied(true)} />
      )}
      {!shape.few &&
        lines.map((line) => <ClosedLine key={line.key} here={here} line={line} menu={menu} />)}
      {!shape.few && more.length > 0 && (
        <RestLine edit={edit} lines={more}>
          {more.map((line) => (
            <ClosedLine key={line.key} here={here} line={line} menu={menu} />
          ))}
        </RestLine>
      )}
      {edit && canTie && <AddTie view={view} edit={edit} stands={links.stands} />}
      <DerivedWindows recordRef={view.ref} dialog={dialog} onDialog={setDialog} />
    </div>
  );
}
