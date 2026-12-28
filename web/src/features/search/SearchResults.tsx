// «Поиск: ветер»: every record with the words. No field stands here: «Найти» and Ctrl+K open the search window
// with these words and chips. The authors are the choice of the whole program, the address does not keep them.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { tabs } from "../../app/tabs/store";
import { FilterChip } from "../../ui/FilterPill";
import { formatValue, plainPreview } from "../../ui/format";
import { langOf } from "../../ui/lang";
import { RowsMove } from "../../ui/motion/RowsMove";
import { Swap } from "../../ui/motion/Swap";
import { RegionState } from "../../ui/RegionState";
import { RowGrid } from "../../ui/RowGrid";
import { drawTitle } from "../../ui/textMarks";
import { FarSearch } from "../crystals/far/FarSearch";
import { useTypedTitles } from "../drafts/typedTitles";
import { useAuthors } from "../find/authors";
import {
  authorsOf,
  type Chip,
  chipId,
  fromSearch,
  narrow,
  own,
  toRecords,
  toSearch,
  withAuthors,
  without,
} from "../find/chips";
import { draftPage } from "../find/draft";
import { Lit, marksOf } from "../find/lit";
import { useOptions } from "../find/options";
import { findWindow, useWordsHere } from "../find/store";
import { recordPath } from "../record/ref";
import { kindGroupOf } from "../records/kindGroups";
import { useRowNeeds } from "../records/listRows";
import { useRecordMenu } from "../records/RecordMenu";
import { FilterMenu } from "./FilterMenu";
import type { SearchParams } from "./params";
import { results } from "./query";
import "./search.css";

type Hit = components["schemas"]["SearchHit"];

/** «Показать ещё» asks for so many more, and never for more than that. */
const STEP = 20;
const MOST = 100;
/** Each way of searching stops at so many: only a smaller number is the number of all. */
const COUNTED = 50;

type SearchVisit = { ref: string; top: number };
// By the key of the history entry: indexes are reused by a push after Back and shared by the tabs.
const visits = new Map<string, SearchVisit>();

// The service may prefix its stored excerpt with the title (sometimes twice).
function excerpt(label: string | null, snippet: string) {
  let text = snippet;
  while (label && (text === label || text.startsWith(`${label} `) || text.startsWith(`${label}. `))) {
    text = text
      .slice(label.length)
      .replace(/^\.\s+/, "")
      .trimStart();
  }
  // the marks of Markdown and formula source are not words to read in a hit
  return plainPreview(text);
}

export function SearchResults({ params }: { params: SearchParams }) {
  return params.q.trim() ? <Results params={params} /> : <Wordless params={params} />;
}

/** Nothing to search for: all records, and the window over them asks for the words. */
function Wordless({ params }: { params: SearchParams }) {
  const navigate = useNavigate();
  const [chosen, choose] = useAuthors();
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, this page is left at once
  useEffect(() => {
    if (params.author) choose(params.author);
    const search = toRecords(withAuthors(fromSearch(params, []), params.author ?? chosen));
    void navigate({ to: "/records", search: search as never, replace: true });
    findWindow.open();
  }, []);
  return null;
}

function Results({ params }: { params: SearchParams }) {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const navigate = useNavigate();
  const [chosen, choose] = useAuthors();
  const [filtering, setFiltering] = useState(false);
  const { q, status, limit, author } = params;
  const authors = author ?? chosen;
  // the question does not wait for the names of the kinds: with them only the chips change
  const plain = useMemo(() => withAuthors(fromSearch(params, []), authors), [params, authors]);
  const { options, nameOf, groups } = useOptions(filtering, plain);
  const chips = useMemo(() => withAuthors(fromSearch(params, groups), authors), [params, groups, authors]);
  const res = useQuery({
    ...results({ q, limit, status, by: narrow(plain) }),
    // other filters for the same words: the rows stay till the next ones have come
    placeholderData: (rows, before) => (before?.queryKey[2].q === q ? rows : undefined),
  });
  useWordsHere(q, chips);

  const set = (patch: Partial<SearchParams>, replace = false) =>
    void navigate({ to: "/search", search: { ...params, ...patch }, replace });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the authors of an address become the choice once
  useEffect(() => {
    if (!author) return;
    choose(author);
    set({ author: undefined }, true);
  }, [author?.join()]);
  const filters = useRef<HTMLDivElement>(null);
  const filter = (next: readonly Chip[], left = status) => {
    const same = String([...own(next).map(chipId), left]) === String([...own(chips).map(chipId), status]);
    if (String(authorsOf(next)) !== String(authorsOf(chips))) choose(authorsOf(next));
    if (!same) set({ ...toSearch(next), status: left, limit: STEP, author: undefined });
  };
  /** The pressed cross goes away with its chip: the focus stays at the filters. */
  const drop = (next: readonly Chip[], left?: string[]) => {
    filters.current?.querySelector("button")?.focus();
    filter(next, left);
  };

  // A new query can reuse this component. Wait until its route and rows belong to the same entry.
  const key = useRouterState({
    select: (s) => (s.status === "idle" ? s.location.state.__TSR_key : undefined),
  });
  const visit = visits.get(key ?? "");
  const appliedKey = useRef<string | undefined>(undefined);
  const asked = useRef("");
  const source = useRef<HTMLAnchorElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const question = JSON.stringify({ ...params, limit: 0, author: undefined });

  function remember(e: MouseEvent<HTMLElement>, ref: string) {
    if (!key || e.defaultPrevented || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    visits.set(key, { ref, top: e.currentTarget.getBoundingClientRect().top });
  }

  useLayoutEffect(() => {
    if (!key) {
      appliedKey.current = undefined;
      return;
    }
    if (appliedKey.current === key || (visit && res.isFetching)) return;
    appliedKey.current = key;
    const more = asked.current === question;
    asked.current = question;
    const pane = heading.current?.closest("main");
    // At narrow widths the document body scrolls in place of the desktop results pane.
    const scroller = pane && getComputedStyle(pane).overflowY !== "visible" ? pane : document.body;
    if (!visit) {
      // left by another way than a hit: the tabs put it back where it was; more rows of one answer move nothing
      if (!more && !tabs.entry(key)?.top) scroller.scrollTop = 0;
      return;
    }
    const row = source.current;
    if (!row) {
      heading.current?.focus();
      return;
    }
    row.focus({ preventScroll: true });
    const viewport = scroller.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    if (visit.top >= viewport.bottom || visit.top + bounds.height <= viewport.top) {
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else {
      scroller.scrollTop += bounds.top - visit.top;
    }
  }, [key, visit, res.isFetching, question]);

  const count = res.data?.candidate_count ?? 0;
  const titled = useTypedTitles();
  const shown = res.data?.items.map(titled) ?? [];
  const removed = useRef<number | null>(null);
  const { menu, windows, review, person } = useRecordMenu({
    scope: JSON.stringify([key, question, authors]),
    finish: (ref) => {
      if (ref) removed.current = shown.findIndex((hit) => hit.ref === ref);
      heading.current?.focus({ preventScroll: true });
    },
  });
  useLayoutEffect(() => {
    if (removed.current === null || res.isFetching) return;
    const links = heading.current?.closest(".sres")?.querySelectorAll<HTMLElement>(".rowgrid__open");
    if (links?.length) links[Math.min(links.length - 1, removed.current)]?.focus({ preventScroll: true });
    removed.current = null;
  });
  const crystal = params.crystal.length === 1 ? params.crystal[0] : undefined;
  const needs = useRowNeeds(null, crystal, review && shown.length > 0, shown);
  const row = (hit: Hit) => {
    const need = needs.get(hit.ref);
    const kind = hit.kind ?? hit.entity_class;
    const title = hit.label ?? t("thoughtSuggestions.untitled");
    const letters = marksOf(title, q);
    const rest = letters.length ? "" : excerpt(hit.label, hit.snippet);
    const line = hit.place ?? (rest ? { text: rest, marks: marksOf(rest, q) } : null);
    return {
      id: hit.ref,
      source: {
        ref: hit.ref,
        label: title,
        status: hit.status,
        crystal: hit.crystal,
        kind_or_class: kind ?? undefined,
      },
      title,
      heading: <Lit text={drawTitle(title)} marks={letters} />,
      snippet: line && <Lit text={line.text} marks={line.marks} />,
      state: hit.status,
      need: need && t(need),
      merged: "merged" in hit && hit.merged === true,
      about: hit.about?.[0]?.label ?? undefined,
      kind: kind ? { code: kind, word: kindGroupOf(groups, kind)?.label ?? kind } : undefined,
      value: formatValue(hit.value, lang),
      at: hit.recorded_at,
    };
  };

  const counted = count > 0 && count < COUNTED && !res.isPlaceholderData;
  return (
    <section className="sres" aria-labelledby="search-title">
      <div className="sres__head sheet-head" ref={filters}>
        <h1 id="search-title" ref={heading} tabIndex={-1}>
          {t("search.title", { q })}
        </h1>
        <FilterMenu
          open={filtering}
          onOpenChange={setFiltering}
          options={options}
          chips={chips}
          onChange={filter}
          onClear={() => filter([], [])}
        />
      </div>
      <div ref={line} className="sres__sub">
        <RowsMove list={line} order={[counted, ...chips.map(chipId)].join(" ")} />
        {counted && (
          <span className="sres__count">
            <Swap>{t("search.found", { count })}</Swap>
          </span>
        )}
        {chips.map((chip) => (
          <FilterChip key={chipId(chip)} onRemove={() => drop(without(chips, chip))}>
            {nameOf(chip)}
          </FilterChip>
        ))}
      </div>
      {res.isPending ? (
        <RegionState state="loading" />
      ) : res.isError ? (
        <RegionState
          state="error"
          message={errorText(res.error, t("region.offline"))}
          retry={() => res.refetch()}
        />
      ) : shown.length ? (
        <>
          <RowGrid
            aria-labelledby="search-title"
            rows={shown.map(row)}
            menu={(r) => menu(r.source)}
            open={(r, props) => (
              <Link
                {...recordPath(r.id)}
                {...props}
                ref={visit?.ref === r.id ? source : undefined}
                onClick={(e) => {
                  props.onClick(e);
                  remember(e, r.id);
                }}
              />
            )}
          />
          {count > shown.length && limit < MOST && (
            <Button
              className="sres__more"
              variant="secondary"
              size="sm"
              isPending={res.isFetching}
              onPress={() => set({ limit: Math.min(MOST, limit + STEP) }, true)}
            >
              {t("search.more")}
            </Button>
          )}
          <FarSearch q={q} />
        </>
      ) : (
        <div className="sres__none">
          <p>{t("find.nothing")}</p>
          <FarSearch q={q}>
            {chips.length || status.length ? (
              <Button size="sm" variant="secondary" onPress={() => drop([], [])}>
                {t("filters.clear")}
              </Button>
            ) : (
              person && (
                <Button size="sm" variant="secondary" onPress={() => void navigate(draftPage(q) as never)}>
                  {t("edit.new_title")}
                </Button>
              )
            )}
          </FarSearch>
        </div>
      )}
      {windows}
    </section>
  );
}
