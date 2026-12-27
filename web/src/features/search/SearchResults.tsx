import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { type MouseEvent, type ReactElement, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { FilterChip, FilterPill } from "../../ui/FilterPill";
import { Unfold } from "../../ui/Fold";
import { plainPreview } from "../../ui/format";
import { Highlight } from "../../ui/Highlight";
import { RegionState } from "../../ui/RegionState";
import { StatusText } from "../../ui/StatusText";
import { CrystalSelect } from "../crystals/CrystalSelect";
import { useCrystal } from "../crystals/choice";
import { FarSearch } from "../crystals/far/FarSearch";
import { kindChoice, kindCode } from "../records/kindChoice";
import { recordPath } from "../records/RecordList";
import { RowSyncMark } from "../team/marks";
import "../records/records.css";
import type { SearchParams } from "./params";
import { ScopeSelect } from "./ScopeSelect";
import type { Scope } from "./scope";
import "./search.css";
import { CreditAuthor } from "../../ui/Author";
import { useKindVocab } from "../crystals/kindVocab";
import { RowVersionMark } from "../versions/marks";

type Hit = components["schemas"]["SearchHit"];

const DEFAULT_KINDS = ["parameter", "fact", "decision", "question", "lesson", "note"];
const STATUSES = [
  "verified",
  "auto_verified",
  "needs_review",
  "draft",
  "rejected",
  "deprecated",
  "superseded",
];

const AUTHOR_LABEL: Record<string, string> = {
  owner: "search.authorOwner",
  agent: "search.authorAgent",
  keeper: "search.authorKeeper",
  person: "search.authorPerson",
  unknown: "search.authorUnknown",
};

function AuthorText({ author, credit }: Pick<Hit, "author" | "credit">) {
  const { t } = useTranslation();
  const key = AUTHOR_LABEL[author ?? "unknown"] ?? "search.authorUnknown";
  return <span className="search-author">{credit ? <CreditAuthor credit={credit} /> : t(key)}</span>;
}

/** Mine before a query: the newest records whose current text was written by the owner. */
function RecentMine() {
  const { t } = useTranslation();
  const { id: crystal, labels } = useCrystal();
  const recent = useQuery(q.recent("mine", 10, crystal));
  return (
    <section className="search-recent" aria-labelledby="search-recent-title">
      <h2 id="search-recent-title">{t("search.recentMine")}</h2>
      {recent.isPending ? (
        <RegionState state="loading" />
      ) : recent.isError ? (
        <RegionState
          state="error"
          message={errorText(recent.error, t("region.offline"))}
          retry={() => recent.refetch()}
        />
      ) : recent.data.items.length === 0 ? (
        <RegionState state="empty" text={t("search.recentEmpty")} />
      ) : (
        <ul className="rows">
          {recent.data.items.map((r) => (
            <li key={r.ref}>
              <Link className="row" {...recordPath(r.ref)}>
                <span className="main">
                  <span className="ttl">{r.label}</span>
                  <span className="search-meta">
                    <AuthorText author={r.author} credit={r.credit} />
                    {labels && r.crystal && <CrystalLabel name={r.crystal.name} />}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type SearchVisit = { key: string; ref: string; top: number; filtersOpen: boolean };
// A push after Back can reuse a history index. The entry key distinguishes the two visits.
const visits = new Map<number, SearchVisit>();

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
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { id: crystal, labels } = useCrystal();
  const res = useQuery(q.search({ ...params, crystal }));
  const vocab = useKindVocab(crystal);
  // A new query can reuse this component. Wait until its route and rows belong to the same entry.
  const entry = useRouterState({ select: (s) => (s.status === "idle" ? s.location.state : undefined) });
  const key = entry?.__TSR_key;
  const saved = entry && visits.get(entry.__TSR_index);
  const visit = saved?.key === key ? saved : undefined;
  const appliedKey = useRef<string | undefined>(undefined);
  const source = useRef<HTMLAnchorElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const filters = useRef<HTMLDivElement>(null);
  // the filters fold is open for one query: a new query closes it
  const [filtersFor, setFiltersFor] = useState<string | null>(null);
  const filtersOpen = filtersFor !== null && filtersFor === (params.q ?? "");
  const groupId = useId();
  // explicit choices per original; otherwise a group opens when Back returns to one of its parts
  const [opened, setOpened] = useState<Map<string, boolean>>(() => new Map());

  function remember(e: MouseEvent<HTMLAnchorElement>, ref: string) {
    if (
      !entry?.__TSR_key ||
      e.defaultPrevented ||
      e.button !== 0 ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey
    )
      return;
    visits.set(entry.__TSR_index, {
      key: entry.__TSR_key,
      ref,
      top: e.currentTarget.getBoundingClientRect().top,
      filtersOpen,
    });
  }

  useLayoutEffect(() => {
    if (!key) {
      appliedKey.current = undefined;
      return;
    }
    if (appliedKey.current === key || (visit && res.isFetching)) return;
    appliedKey.current = key;
    const pane = heading.current?.closest("main");
    // At narrow widths the document body scrolls in place of the desktop results pane.
    const scroller = pane && getComputedStyle(pane).overflowY !== "visible" ? pane : document.body;
    if (!visit) {
      scroller.scrollTop = 0;
      return;
    }
    setFiltersFor(visit.filtersOpen ? (params.q ?? "") : null);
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
  }, [key, visit, res.isFetching, params.q]);

  const set = (patch: Partial<SearchParams>) => navigate({ to: "/search", search: { ...params, ...patch } });
  const scope: Scope = params.author ?? "all";
  const chooseScope = (author: Scope) => set({ author, limit: 10 });
  const kinds = [...new Set(params.kind.map((code) => kindCode(vocab.data, code)))];
  const toggle = (group: "kind" | "status", code: string) => {
    const values = group === "kind" ? kinds : params.status;
    return set({ [group]: values.includes(code) ? values.filter((x) => x !== code) : [...values, code] });
  };
  const label = (group: "kind" | "status", code: string) =>
    group === "kind"
      ? kindChoice(vocab.data, code, i18n.language)
      : t(`status.${code}`, { defaultValue: code });
  const active = [...kinds.map((k) => label("kind", k)), ...params.status.map((s) => label("status", s))];
  const editQuery = {
    label: t("nav.search"),
    onPress: () => document.querySelector<HTMLInputElement>('[role="search"] input')?.focus(),
  };

  // An original and its parts that are all hits of this (already scoped) result fold into one group.
  const byRef = new Map((res.data?.items ?? []).map((h) => [h.ref, h] as const));
  const ancestors = new Set<string>();
  let parent = visit && byRef.get(visit.ref)?.part_of;
  while (parent && !ancestors.has(parent)) {
    ancestors.add(parent);
    parent = byRef.get(parent)?.part_of;
  }
  const row = (h: Hit, part = false) => {
    const exact = h.matches.some((m) => m.channel === "code_exact");
    const snippet = excerpt(h.label, h.snippet);
    return (
      <Link
        className="row"
        {...recordPath(h.ref)}
        ref={visit?.ref === h.ref ? source : undefined}
        onClick={(e) => remember(e, h.ref)}
      >
        <span className="main">
          <span className="ttl">{h.label ?? h.ref}</span>
          {snippet && (
            <span className="search-snippet">
              <Highlight text={snippet} query={params.q} />
            </span>
          )}
          {exact && <span className="exact">{t("search.exactCode")}</span>}
          {part && <span className="search-part">{t("search.part")}</span>}
          {labels && h.crystal ? (
            <span className="search-meta">
              <AuthorText author={h.author} credit={h.credit} />
              <CrystalLabel name={h.crystal.name} />
            </span>
          ) : (
            <AuthorText author={h.author} credit={h.credit} />
          )}
          <RowSyncMark recordRef={h.ref} />
          <RowVersionMark other={h.other_version} />
          {(h.status === "deprecated" || h.status === "superseded" || h.status === "rejected") && (
            <StatusText status={h.status} />
          )}
        </span>
      </Link>
    );
  };

  function resultItem(hit: Hit, nested = false): ReactElement {
    const parts = (hit.parts ?? []).flatMap((ref) => byRef.get(ref) ?? []);
    if (!parts.length) return <li key={hit.ref}>{row(hit, nested)}</li>;
    const open = opened.get(hit.ref) ?? ancestors.has(hit.ref);
    const listId = `${groupId}-${hit.ref}`;
    return (
      <li key={hit.ref} className="search-group">
        {row(hit, nested)}
        <button
          type="button"
          className="chipbtn search-group-toggle"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpened((m) => new Map(m).set(hit.ref, !open))}
        >
          {t(open ? "search.partsHide" : "search.partsShow", { count: parts.length })}
        </button>
        {/* a group that Back opened stands open at once: the row the person came from is measured now */}
        <Unfold open={open} still={!opened.has(hit.ref)}>
          <ul
            id={listId}
            className="rows search-parts"
            aria-label={t("search.partsOf", { label: hit.label ?? hit.ref })}
          >
            {parts.map((part) => resultItem(part, true))}
          </ul>
        </Unfold>
      </li>
    );
  }

  if (!params.q.trim())
    return (
      <section className="search-results" aria-label={t("nav.search")}>
        <div className="search-tools">
          <ScopeSelect value={scope} onChange={chooseScope} />
          <CrystalSelect />
        </div>
        {scope === "mine" ? (
          <RecentMine />
        ) : (
          <RegionState state="empty" text={t("search.prompt")} action={editQuery} />
        )}
      </section>
    );
  return (
    <section className="search-results" aria-labelledby="search-title">
      <div className="page-head">
        <h1 id="search-title" ref={heading} tabIndex={-1}>
          {t("search.title", { q: params.q })}
        </h1>
        {res.data && <span className="count">{t("search.found", { count: res.data.candidate_count })}</span>}
      </div>
      <div className="search-tools">
        <ScopeSelect value={scope} onChange={chooseScope} />
        <CrystalSelect />
        <div ref={filters} className="search-filters">
          <FilterPill
            count={active.length}
            open={filtersOpen}
            onOpenChange={(open) => setFiltersFor(open ? (params.q ?? "") : null)}
            onReset={() => set({ kind: [], status: [] })}
          >
            {(["kind", "status"] as const).map((group) => {
              const selected = group === "kind" ? kinds : params.status;
              const options = group === "kind" ? (vocab.data?.map((k) => k.code) ?? DEFAULT_KINDS) : STATUSES;
              return (
                <fieldset key={group} className="uifilter__group">
                  <legend>{t(`filters.${group}`)}</legend>
                  <div className="filters">
                    {[...new Set([...options, ...selected])].map((code) => (
                      <button
                        key={code}
                        type="button"
                        className="chipbtn"
                        aria-pressed={selected.includes(code)}
                        onClick={() => toggle(group, code)}
                      >
                        {label(group, code)}
                      </button>
                    ))}
                  </div>
                </fieldset>
              );
            })}
            {res.data?.semantic === "unavailable" && <p className="note-line">{t("search.semanticOff")}</p>}
          </FilterPill>
        </div>
        {/* each chosen filter is a chip with a cross beside the pill */}
        {kinds.map((code) => (
          <FilterChip key={`k:${code}`} onRemove={() => toggle("kind", code)}>
            {label("kind", code)}
          </FilterChip>
        ))}
        {params.status.map((code) => (
          <FilterChip key={`s:${code}`} onRemove={() => toggle("status", code)}>
            {label("status", code)}
          </FilterChip>
        ))}
        {/* all of them away in one click, in sight (the panel's own button is behind the pill); focus goes back to
            the pill, the button itself disappears */}
        {active.length > 0 && (
          <button
            type="button"
            className="navlink uifilter__reset"
            onClick={() => {
              filters.current?.querySelector<HTMLElement>(".uifilter__btn")?.focus();
              set({ kind: [], status: [] });
            }}
          >
            {t("filters.clear")}
          </button>
        )}
      </div>
      {res.isPending ? (
        <RegionState state="loading" />
      ) : res.isError ? (
        <RegionState
          state="error"
          message={errorText(res.error, t("region.offline"))}
          retry={() => res.refetch()}
        />
      ) : res.data.items.length === 0 ? (
        <RegionState
          state="empty"
          text={
            active.length
              ? t("filters.empty")
              : scope === "mine"
                ? t("search.nothingMine", { q: params.q })
                : scope === "ai"
                  ? t("search.nothingAi", { q: params.q })
                  : t("search.nothing", { q: params.q })
          }
          action={
            scope !== "all"
              ? { label: t("search.wholeBase"), onPress: () => chooseScope("all") }
              : active.length
                ? undefined
                : editQuery
          }
        />
      ) : (
        <>
          <ul className="rows">
            {res.data.items.filter((h) => !(h.part_of && byRef.has(h.part_of))).map((h) => resultItem(h))}
          </ul>
          {res.data.candidate_count > res.data.items.length && params.limit < 100 && (
            <div className="more">
              <Button
                variant="secondary"
                size="sm"
                onPress={() => set({ limit: Math.min(100, params.limit + 20) })}
              >
                {t("search.more")}
              </Button>
            </div>
          )}
        </>
      )}
      <FarSearch q={params.q} />
    </section>
  );
}
