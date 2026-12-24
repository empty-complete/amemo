import { Button, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { Icon } from "../../ui/icons";
import { PillSelect } from "../../ui/PillSelect";
import { RegionState } from "../../ui/RegionState";
import { TagFilter } from "../records/RecordFilters";
import { kindLabel } from "../records/RecordList";
import "../records/records.css";
import { CrystalSelect } from "../crystals/CrystalSelect";
import { rememberCrystal, sortCrystals, useCrystal } from "../crystals/choice";
import { CrystalLegend } from "../map/CrystalLegend";
import { type MapSummary, MemoryMap, useMapGraph } from "../map/MemoryMap";
import type { Family, Filter } from "../map/model";
import { hasScope, type MapScope, savedScope, saveScope } from "../map/prefs";
import { type AuthorScope, vaultStats } from "../map/roles";
import { crystalShapes } from "../map/shapes";
import type { MapView } from "../map/view";
import { ScopeSelect } from "../search/ScopeSelect";
import { placeStore } from "../write/place";
import "./home.css";
import { useKindVocab } from "../crystals/kindVocab";
import { useAnchoredPanel } from "./anchor";
import { useMoleculeHighlight } from "./moleculeHighlight";

const FAM: Family[] = ["source", "work", "object"];

type HomeVisit = {
  key: string;
  selected: string | null;
  depth: number;
  view?: MapView;
  focus: "map" | "search" | { href: string };
};
// One small snapshot per Home history slot in this document. A push after Back
// can reuse an index, so also check the router's unique entry key.
const visits = new Map<number, HomeVisit>();

type Folder = components["schemas"]["Folder"];
const flatFolders = (fs: Folder[], depth = 0): { path: string; name: string; depth: number }[] =>
  fs.flatMap((f) => [{ path: f.path, name: f.name, depth }, ...flatFolders(f.children, depth + 1)]);

/** Главная (разд. 5.2): всё граф базы — вход; список записей остаётся под «Все записи». */
export function HomeMap({
  families,
  pending,
  center,
  project,
  scope = {},
  exact,
}: {
  families?: string;
  pending: boolean;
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
  const [visit] = useState(() => {
    const state = router.state.location.state;
    const saved = visits.get(state.__TSR_index);
    return saved && saved.key === state.__TSR_key ? saved : undefined;
  });
  const readView = useRef<() => MapView>(null);
  const home = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(visit?.focus);
  const base = useQuery(q.base());
  const [selected, setSelected] = useState<string | null>(visit?.selected ?? null);
  const [depth, setDepth] = useState(visit?.depth ?? 2);
  const [summary, setSummary] = useState<MapSummary | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  // author scope: ?author=mine|agents|keeper|ai in the address (validated by the route), absent — All
  const authorScope = useRouterState({
    select: (s) => (s.location.search as { author?: AuthorScope }).author ?? "all",
  });
  const roles = useQuery({ ...q.graphRoles(authorScope), enabled: statsOpen });
  const { id: chosenId, crystal: chosen, crystals } = useCrystal();
  const crystal = exact ? null : chosenId;
  // every crystal on one map: shapes tell them apart, a legend names them
  const plan = useMemo(
    () => (!crystal && crystals.length > 1 ? crystalShapes(sortCrystals(crystals, i18n.language)) : null),
    [crystal, crystals, i18n.language],
  );
  // ?molecule=<id>: highlight a named group on the same map (MemoryMap narrows it to visible members)
  const group = useMoleculeHighlight();
  const filtersId = useId();
  const filtersButton = useRef<HTMLButtonElement>(null);
  const statsButton = useRef<HTMLButtonElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const statsPlace = useAnchoredPanel(statsOpen, statsButton, stage, 288);
  const filtersPlace = useAnchoredPanel(filtersOpen, filtersButton, stage, 288);
  const fams = useMemo(() => new Set((families?.split(",") ?? []) as Family[]), [families]);
  const filter: Filter = useMemo(() => ({ families: fams, pendingOnly: pending }), [fams, pending]);
  const kinds = useKindVocab();
  const tree = useQuery(q.folders());
  // без фильтров в адресе — последний выбор на этом устройстве
  const scoped = hasScope(scope);
  // biome-ignore lint/correctness/useExhaustiveDependencies: один раз при открытии главной
  useEffect(() => {
    const saved = savedScope();
    if (!visit && !scoped && !center && !exact && hasScope(saved))
      navigate({ to: "/", search: (s: object) => ({ ...s, view: "map", ...saved }) as never, replace: true });
  }, []);
  const set = (
    patch: MapScope & {
      f?: string;
      pending?: boolean;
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
        if (!state?.__TSR_key || state.__TSR_index === toLocation.state.__TSR_index) return;
        const active = document.activeElement;
        const href = active?.closest(".home__card a")?.getAttribute("href");
        visits.set(state.__TSR_index, {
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

  if (
    graph.data &&
    graph.data.nodes.length === 0 &&
    !center &&
    !scoped &&
    !crystal &&
    !fams.size &&
    !pending
  ) {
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
  // the title is the switcher's value; with one crystal only, the name of the base (= its main crystal)
  const title = chosen?.name ?? (crystals.length > 1 ? t("crystals.all") : (base.data?.name ?? "amemo"));
  const line = summary
    ? t("home.summary", {
        scope:
          center || scoped || chosen || crystals.length < 2
            ? center
              ? t("map.around")
              : scoped
                ? t("home.filtered")
                : t("map.name")
            : `${t("map.name")} · ${t("crystals.count", { count: crystals.length })}`,
        atoms: t("home.atoms", { count: summary.atoms }),
        links: t("map.links", { count: summary.links }),
      })
    : "";

  const kindOptions = kinds.data ?? [];
  const highlights = [...fams].map((f) => t(`home.f_${f}`));
  if (pending) highlights.push(t("home.f_pending"));
  const active = [];
  if (highlights.length) active.push(t("home.highlighted", { names: highlights.join(", ") }));
  if (!center) {
    if (scope.tag?.length) active.push(scope.tag.map((tag) => `#${tag}`).join(", "));
    if (scope.kind)
      active.push(
        t("home.active_value", {
          label: t("filters.kind"),
          value: kindLabel(kindOptions, scope.kind, i18n.language),
        }),
      );
    if (scope.folder)
      active.push(
        t("home.active_value", {
          label: t("home.folder"),
          value: scope.folder === "-" ? t("folders.unfiled") : scope.folder,
        }),
      );
  }
  const clearFilters = () => {
    const patch = center ? {} : { tag: undefined, kind: undefined, folder: undefined };
    if (!center) saveScope({});
    set({ ...patch, f: undefined, pending: undefined });
    filtersButton.current?.focus();
  };

  return (
    <div ref={home} className="home">
      <header className="home__head">
        <div className="home__intro">
          <h1>{title}</h1>
          {line && <p className="home__line">{line}</p>}
        </div>
        <div className="home__actions">
          {center && (
            <button type="button" className="navlink" onClick={() => set({ center: undefined })}>
              {t("map.all")}
            </button>
          )}
          <ScopeSelect
            value={authorScope}
            onChange={(value) => set({ author: value === "all" ? undefined : value })}
          />
          <CrystalSelect />
          <Button
            ref={statsButton}
            size="sm"
            variant="tertiary"
            className="home__disclosure"
            aria-expanded={statsOpen}
            aria-controls={`${filtersId}-stats`}
            onPress={() => {
              setStatsOpen(!statsOpen);
              setFiltersOpen(false);
            }}
          >
            {t("roles.stats")}
            <Icon name="down" size={14} />
          </Button>
          <Button
            ref={filtersButton}
            size="sm"
            variant="tertiary"
            className="home__disclosure"
            aria-expanded={filtersOpen}
            aria-controls={filtersId}
            aria-describedby={active.length ? `${filtersId}-active` : undefined}
            onPress={() => {
              setFiltersOpen(!filtersOpen);
              setStatsOpen(false);
            }}
          >
            {t("filters.title")}
            <Icon name="down" size={14} />
          </Button>
        </div>
        {active.length > 0 && (
          <div className="home__current">
            <span id={`${filtersId}-active`}>{active.join(" · ")}</span>
            <Button size="sm" variant="ghost" className="home__reset" onPress={clearFilters}>
              {t("home.clear")}
            </Button>
          </div>
        )}
      </header>
      <div ref={stage} className="home__stage">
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
        <section
          id={`${filtersId}-stats`}
          hidden={!statsOpen}
          className="home__overlay home__stats"
          style={statsPlace}
          aria-label={t("roles.stats")}
        >
          {roles.data ? (
            <>
              <dl>
                {Object.entries(vaultStats(roles.data)).map(([key, value]) => (
                  <div key={key}>
                    <dt>{t(`roles.stat_${key}`)}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <p className="home__label">{t("roles.note", { scope: t(`roles.scope_${authorScope}`) })}</p>
            </>
          ) : roles.isError ? (
            <RegionState state="error" message={t("region.offline")} retry={() => roles.refetch()} />
          ) : statsOpen ? (
            <p className="home__label">{t("region.loading")}</p>
          ) : null}
        </section>
        <section
          id={filtersId}
          hidden={!filtersOpen}
          className="home__overlay home__filter-panel"
          style={filtersPlace}
          aria-label={t("home.scope")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setFiltersOpen(false);
              filtersButton.current?.focus();
            }
          }}
        >
          <p className="home__label" id={`${filtersId}-highlight`}>
            {t("home.filters")}
          </p>
          <ToggleButtonGroup
            size="sm"
            selectionMode="multiple"
            selectedKeys={new Set([...fams, ...(pending ? ["pending"] : [])])}
            onSelectionChange={(keys) => {
              const k = [...keys].map(String);
              set({
                f: k.filter((x) => x !== "pending").join(",") || undefined,
                pending: k.includes("pending") || undefined,
              });
            }}
            aria-labelledby={`${filtersId}-highlight`}
            className="home__filters"
          >
            {[...FAM, "pending"].map((f, i) => (
              <ToggleButton key={f} id={f} className="home__chip" data-family={f}>
                {i > 0 && <ToggleButtonGroup.Separator />}
                <i aria-hidden="true" />
                {t(`home.f_${f}`)}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          {!center && (
            // biome-ignore lint/a11y/useSemanticElements: строка фильтров карты, не поля формы
            <div className="home__scope" role="group" aria-label={t("home.scope")}>
              <TagFilter value={scope.tag ?? []} onChange={(tag) => setScope({ ...scope, tag })} />
              <PillSelect
                label={t("filters.kind")}
                value={scope.kind ?? ""}
                onChange={(v) => setScope({ ...scope, kind: v })}
              >
                <option value="">{t("filters.kind_any")}</option>
                {scope.kind && !kindOptions.some((k) => k.code === scope.kind) && (
                  <option value={scope.kind}>{scope.kind}</option>
                )}
                <optgroup label={t("filters.kinds")}>
                  {kinds.data?.map((k) => (
                    <option key={k.code} value={k.code}>
                      {kindLabel(kinds.data, k.code, i18n.language)}
                    </option>
                  ))}
                </optgroup>
              </PillSelect>
              <PillSelect
                label={t("home.folder")}
                value={scope.folder ?? ""}
                onChange={(v) => setScope({ ...scope, folder: v })}
              >
                <option value="">{t("home.folder_any")}</option>
                {scope.folder && scope.folder !== "-" && !folders.some((f) => f.path === scope.folder) && (
                  <option value={scope.folder}>{scope.folder}</option>
                )}
                {folders.map((f) => (
                  <option key={f.path} value={f.path}>
                    {"  ".repeat(f.depth)}
                    {f.name}
                  </option>
                ))}
                <option value="-">{t("folders.unfiled")}</option>
              </PillSelect>
            </div>
          )}
          <ul className="legend" aria-label={t("home.legend")}>
            {FAM.map((f) => (
              <li key={f} data-family={f}>
                <i aria-hidden="true" />
                {t(`home.f_${f}`)}
              </li>
            ))}
            <li data-ring="pending">
              <i aria-hidden="true" />
              {t("home.l_pending")}
            </li>
          </ul>
        </section>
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
