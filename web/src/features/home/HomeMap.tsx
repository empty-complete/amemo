import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { tabs } from "../../app/tabs/store";
import { FilterChip, FilterPill, FilterRow } from "../../ui/FilterPill";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { TagFilter } from "../records/RecordFilters";
import { kindLabel } from "../records/RecordList";
import "../records/records.css";
import { CrystalSelect } from "../crystals/CrystalSelect";
import { rememberCrystal, sortCrystals, useCrystal } from "../crystals/choice";
import { CrystalLegend } from "../map/CrystalLegend";
import { type MapSummary, MemoryMap, useMapGraph } from "../map/MemoryMap";
import type { Family, Filter } from "../map/model";
import { hasScope, type MapScope, savedScope, saveScope } from "../map/prefs";
import type { AuthorScope } from "../map/roles";
import { crystalShapes } from "../map/shapes";
import type { MapView } from "../map/view";
import { SCOPE_CHOICES } from "../search/scope";
import { placeStore } from "../write/place";
import "./home.css";
import { useKindVocab } from "../crystals/kindVocab";
import { useMoleculeHighlight } from "./moleculeHighlight";

const FAM: Family[] = ["source", "work", "object"];

type HomeVisit = {
  key: string;
  selected: string | null;
  depth: number;
  view?: MapView;
  focus: "map" | "search" | { href: string };
};
// One small snapshot per Home history entry in this document, by the router's unique key: indexes are reused by a
// push after Back and shared by the tabs.
const visits = new Map<string, HomeVisit>();

type Folder = components["schemas"]["Folder"];
const flatFolders = (fs: Folder[], depth = 0): { path: string; name: string; depth: number }[] =>
  fs.flatMap((f) => [{ path: f.path, name: f.name, depth }, ...flatFolders(f.children, depth + 1)]);

/** Главная (разд. 5.2): всё граф базы — вход; список записей остаётся под «Все записи». */
export function HomeMap({
  families,
  center,
  project,
  scope = {},
  exact,
}: {
  families?: string;
  center?: string;
  project?: string;
  /** Фильтры обзора из адреса: теги, вид, папка. */
  scope?: MapScope;
  /** Exactly these records at depth 0 (?atoms=…): every crystal, no saved filters. */
  exact?: string[];
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  const [visit] = useState(() => visits.get(router.state.location.state.__TSR_key ?? ""));
  const readView = useRef<() => MapView>(null);
  const home = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(visit?.focus);
  const [selected, setSelected] = useState<string | null>(visit?.selected ?? null);
  const [depth, setDepth] = useState(visit?.depth ?? 2);
  const [summary, setSummary] = useState<MapSummary | null>(null);
  // author scope: ?author=mine|agents|keeper|ai in the address (validated by the route), absent — All
  const authorScope = useRouterState({
    select: (s) => (s.location.search as { author?: AuthorScope }).author ?? "all",
  });
  const { id: chosenId, crystals } = useCrystal();
  const crystal = exact ? null : chosenId;
  // every crystal on one map: shapes tell them apart, a legend names them
  const plan = useMemo(
    () => (!crystal && crystals.length > 1 ? crystalShapes(sortCrystals(crystals, i18n.language)) : null),
    [crystal, crystals, i18n.language],
  );
  // ?molecule=<id>: highlight a named group on the same map (MemoryMap narrows it to visible members)
  const group = useMoleculeHighlight();
  const fams = useMemo(() => new Set((families?.split(",") ?? []) as Family[]), [families]);
  const filter: Filter = useMemo(() => ({ families: fams }), [fams]);
  const kinds = useKindVocab();
  const tree = useQuery(q.folders());
  // без фильтров в адресе — последний выбор на этом устройстве
  const scoped = hasScope(scope);
  // the whole map: the number of its records is the one of the library, from the same answer
  const whole = !center && !project && !exact && !scoped && authorScope === "all";
  const library = useQuery({ ...q.folders({ crystal, author: "library" }), enabled: whole });
  // biome-ignore lint/correctness/useExhaustiveDependencies: один раз при открытии главной
  useEffect(() => {
    const saved = savedScope();
    if (!visit && !scoped && !center && !exact && hasScope(saved))
      navigate({ to: "/", search: (s: object) => ({ ...s, view: "map", ...saved }) as never, replace: true });
  }, []);
  const set = (
    patch: MapScope & {
      f?: string;
      center?: string;
      author?: AuthorScope;
      crystal?: undefined;
    },
  ) =>
    // any other view of the map leaves a finding's exact graph
    navigate({
      to: "/",
      search: (s: object) => ({ ...s, view: "map", atoms: undefined, ...patch }) as never,
      replace: true,
    });
  const setScope = (next: MapScope) => {
    const clean: MapScope = {
      tag: next.tag?.length ? next.tag : undefined,
      kind: next.kind || undefined,
      folder: next.folder || undefined,
    };
    saveScope(clean);
    set(clean);
  };
  const graph = useMapGraph({
    centerRef: center,
    depth,
    project,
    crystal,
    scope,
    author: authorScope,
    group,
  });

  useLayoutEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
        const state = fromLocation?.state;
        if (!state?.__TSR_key || tabs.stays(state, toLocation.state)) return;
        const active = document.activeElement;
        const href = active?.closest(".home__card a")?.getAttribute("href");
        visits.set(state.__TSR_key, {
          key: state.__TSR_key,
          selected,
          depth,
          view: readView.current?.(),
          focus:
            returnFocus.current ??
            (href ? { href } : active?.matches('[role="search"] input') ? "search" : "map"),
        });
      }),
    [router, selected, depth],
  );

  useLayoutEffect(() => {
    if (graph.isFetching || !home.current) return;
    if (
      graph.data &&
      selected &&
      selected === visit?.selected &&
      !graph.data.nodes.some((n) => n.ref === selected)
    )
      setSelected(null);
    const focus = returnFocus.current;
    if (!focus) return;
    returnFocus.current = undefined;
    const target =
      focus === "search"
        ? document.querySelector<HTMLElement>('[role="search"] input')
        : typeof focus === "object"
          ? Array.from(home.current.querySelectorAll<HTMLAnchorElement>(".home__card a")).find(
              (a) => a.getAttribute("href") === focus.href,
            )
          : null;
    (
      target ??
      home.current.querySelector<HTMLElement>('[role="application"]') ??
      home.current.querySelector("button")
    )?.focus({ preventScroll: true });
  }, [graph.data, graph.isFetching, selected, visit]);

  if (graph.data && graph.data.nodes.length === 0 && !center && !scoped && !crystal && !fams.size) {
    return (
      <div ref={home} className="home home--empty">
        <RegionState
          state="empty"
          text={t("home.empty")}
          action={{ label: t("home.write"), onPress: placeStore.openCapture }}
        />
      </div>
    );
  }

  const folders = flatFolders(tree.data?.folders ?? []);
  // the switcher beside it names the crystal, so the line only counts. Catalyst's own crystal holds nothing
  // but its notes; a map that shows only a part says so itself (map.truncated)
  const records =
    whole && !summary?.isolated
      ? library.data && (library.data.total || library.data.keeper)
      : summary?.atoms;
  const line = [
    center ? t("map.around") : scoped || authorScope !== "all" ? t("home.filtered") : "",
    ...(summary && !summary.truncated && records !== undefined
      ? [t("home.atoms", { count: records }), t("map.links", { count: summary.links })]
      : []),
  ]
    .filter(Boolean)
    .join(" · ");

  const tags = scope.tag ?? [];
  const toggleFamily = (f: Family) =>
    set({ f: FAM.filter((x) => (x === f) !== fams.has(x)).join(",") || undefined });
  const chosen: { key: string; name: string; remove: () => void }[] = [];
  if (!center) {
    for (const tag of tags)
      chosen.push({
        key: `t:${tag}`,
        name: `#${tag}`,
        remove: () => setScope({ ...scope, tag: tags.filter((x) => x !== tag) }),
      });
    if (scope.kind)
      chosen.push({
        key: "kind",
        name: kindLabel(kinds.data ?? [], scope.kind, i18n.language),
        remove: () => setScope({ ...scope, kind: undefined }),
      });
    if (scope.folder)
      chosen.push({
        key: "folder",
        name: scope.folder === "-" ? t("folders.unfiled") : scope.folder,
        remove: () => setScope({ ...scope, folder: undefined }),
      });
  }
  if (authorScope !== "all")
    chosen.push({
      key: "author",
      name: t(`search.scope_${authorScope}`),
      remove: () => set({ author: undefined }),
    });
  for (const f of FAM)
    if (fams.has(f)) chosen.push({ key: f, name: t(`home.f_${f}`), remove: () => toggleFamily(f) });
  const clearFilters = () => {
    // around a record the filters of the overview are not in force: they stay for the whole map
    if (!center) saveScope({});
    set({
      ...(center ? {} : { tag: undefined, kind: undefined, folder: undefined }),
      f: undefined,
      author: undefined,
    });
  };

  return (
    <div ref={home} className="home">
      <header className="home__head">
        <div className="home__intro">
          <h1>{t("map.name")}</h1>
          {line && <p className="home__line">{line}</p>}
        </div>
        <div className="home__actions">
          {center && (
            <button type="button" className="navlink" onClick={() => set({ center: undefined })}>
              {t("map.all")}
            </button>
          )}
          <CrystalSelect />
          <FilterPill count={chosen.length} onReset={clearFilters} placement="bottom end" sheet>
            {!center && (
              <>
                <FilterRow label={t("filters.tag")}>
                  <TagFilter value={tags} onChange={(tag) => setScope({ ...scope, tag })} chips={false} />
                </FilterRow>
                <FilterRow label={t("filters.kind")}>
                  <Select
                    label={t("filters.kind")}
                    value={scope.kind ?? ""}
                    onChange={(v) => setScope({ ...scope, kind: v })}
                  >
                    <option value="">{t("filters.kind_any")}</option>
                    {scope.kind && !kinds.data?.some((k) => k.code === scope.kind) && (
                      <option value={scope.kind}>{scope.kind}</option>
                    )}
                    <optgroup label={t("filters.kinds")}>
                      {kinds.data?.map((k) => (
                        <option key={k.code} value={k.code}>
                          {kindLabel(kinds.data, k.code, i18n.language)}
                        </option>
                      ))}
                    </optgroup>
                  </Select>
                </FilterRow>
                <FilterRow label={t("home.folder")}>
                  <Select
                    label={t("home.folder")}
                    value={scope.folder ?? ""}
                    onChange={(v) => setScope({ ...scope, folder: v })}
                  >
                    <option value="">{t("home.folder_any")}</option>
                    {scope.folder &&
                      scope.folder !== "-" &&
                      !folders.some((f) => f.path === scope.folder) && (
                        <option value={scope.folder}>{scope.folder}</option>
                      )}
                    {folders.map((f) => (
                      <option key={f.path} value={f.path}>
                        {"  ".repeat(f.depth)}
                        {f.name}
                      </option>
                    ))}
                    <option value="-">{t("folders.unfiled")}</option>
                  </Select>
                </FilterRow>
              </>
            )}
            <FilterRow label={t("search.scope")}>
              <Select
                label={t("search.scope")}
                value={authorScope}
                onChange={(v) => set({ author: v === "all" ? undefined : (v as AuthorScope) })}
              >
                {SCOPE_CHOICES.map((who) => (
                  <option key={who} value={who}>
                    {t(`search.scope_${who}`)}
                  </option>
                ))}
                {/* «Агенты и Каталист» of an older address */}
                {authorScope === "ai" && <option value="ai">{t("search.scope_ai")}</option>}
              </Select>
            </FilterRow>
            <fieldset className="uifilter__group">
              <legend>{t("home.filters")}</legend>
              <div className="filters">
                {FAM.map((f) => (
                  <button
                    key={f}
                    type="button"
                    className="chipbtn home__family"
                    data-family={f}
                    aria-pressed={fams.has(f)}
                    onClick={() => toggleFamily(f)}
                  >
                    {t(`home.f_${f}`)}
                  </button>
                ))}
              </div>
            </fieldset>
          </FilterPill>
        </div>
        {chosen.length > 0 && (
          <div className="home__chosen">
            {chosen.map((x) => (
              <FilterChip key={x.key} onRemove={x.remove}>
                {x.name}
              </FilterChip>
            ))}
          </div>
        )}
      </header>
      <div className="home__stage">
        <MemoryMap
          viewRef={readView}
          initialView={visit?.key === router.state.location.state.__TSR_key ? visit?.view : undefined}
          height="100%"
          centerRef={center}
          project={project}
          filter={filter}
          card="floating"
          depth={depth}
          onDepthChange={setDepth}
          onAround={(id) => {
            // the exact graph shows records of every crystal: «Вокруг» from it keeps all crystals
            if (exact && chosenId) rememberCrystal(null);
            set({ center: id, ...(exact ? { crystal: undefined } : {}) });
          }}
          selected={selected}
          onSelect={setSelected}
          onSummary={setSummary}
          scope={center ? undefined : scope}
          author={authorScope}
          crystal={crystal}
          shapes={plan?.shapes}
          group={group}
          exact={exact}
        />
        {plan && <CrystalLegend plan={plan} />}
      </div>
      <div className="home__foot">
        <span className="home__keys">{t("home.keys")}</span>
        <Link className="navlink" to="/" search={{}}>
          {t("capture.backToCapture")}
        </Link>
        <Link className="navlink" to="/records">
          {t("home.all")}
        </Link>
      </div>
    </div>
  );
}
