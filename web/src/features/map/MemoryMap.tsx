import { Button, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  lazy,
  type Ref,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { SelectionIndicator } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText, readError } from "../../api/errors";
import { q } from "../../api/queries";
import { useWidth } from "../../app/shell/width";
import { shortcuts } from "../../app/shortcuts";
import { Icon } from "../../ui/icons";
import { langOf } from "../../ui/lang";
import { useReducedMotion } from "../../ui/motion/effects";
import { RegionState } from "../../ui/RegionState";
import { launchContext, ownerKey, previewEntries } from "../chat/context";
import { linkKey, MoleculeBadge, type MoleculeHighlight } from "../home/moleculeHighlight";
import { kindLabel, recordPath } from "../records/RecordLinks";
import { placeStore } from "../write/place";
import { mapBus } from "./bus";
import { CrystalLegend } from "./CrystalLegend";
import { useMapColors } from "./colors";
import type { MapCanvasApi } from "./MapCanvas";
import { MapCard } from "./MapCard";
import { arrowNeighbour, buildMap, hubsOf, mostConnected } from "./model";
import { type MapScope, useLabelMax } from "./prefs";
import { type AuthorScope, authorHidden } from "./roles";
import { induced } from "./selection";
import type { ShapePlan } from "./shapes";
import type { MapView } from "./view";
import "./map.css";
import { useKindVocab } from "../crystals/kindVocab";

const MapCanvas = lazy(() => import("./MapCanvas"));
const Map3D = lazy(() => import("./Map3D"));

let gl: boolean | undefined;
/** Есть ли WebGL 2 — проверяется один раз: каждый контекст держит ресурсы видеокарты. */
const webgl = () => {
  if (gl === undefined) {
    try {
      const c = document.createElement("canvas");
      const ctx = c.getContext("webgl2");
      gl = !!ctx;
      ctx?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      gl = false;
    }
  }
  return gl;
};

export interface MapSummary {
  atoms: number;
  links: number;
  /** Not every record of this view is drawn: the counts are of the drawn part. */
  truncated: boolean;
  /** Only the records the person picked are drawn. */
  isolated: boolean;
}

export interface MemoryMapProps {
  initialView?: MapView;
  viewRef?: Ref<() => MapView>;
  centerRef?: string;
  project?: string;
  depth?: number;
  onDepthChange?: (depth: number) => void;
  height: number | string;
  card?: "below" | "floating" | "none";
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  onAround?: (id: string) => void;
  onSummary?: (s: MapSummary | null) => void;
  label?: string;
  showDepth?: boolean;
  /** Фильтры обзора (главная): теги, вид, папка; к окрестности записи не применяются. */
  scope?: MapScope;
  /** Filter by current writer, keeping the complete group's layout when switching authors. */
  author?: AuthorScope;
  /** Only this crystal's records (the crystal switcher); null — every crystal. */
  crystal?: string | null;
  /** Node shape by crystal id when every crystal is shown (shapes.ts). */
  plan?: ShapePlan | null;
  /** Named group to highlight (?molecule=…): only its members already on this map and visible in the author scope,
   * and only the real links among them; positions, selection and the camera stay as they are. */
  group?: MoleculeHighlight;
  /** Open with exactly these records selected and isolated at depth 0. */
  exact?: string[];
}

type MapRequest = Pick<
  MemoryMapProps,
  "centerRef" | "depth" | "project" | "crystal" | "scope" | "author" | "group"
>;

/** A group highlights the existing map. A complete map can hide other writers without moving nodes.
 * A truncated neighborhood needs a separate server query so the author filter precedes the limit. */
export function useMapGraph({
  centerRef,
  depth,
  project,
  crystal,
  scope,
  author = "all",
  group,
}: MapRequest) {
  const around = { ref: centerRef, depth, project, crystal };
  const grouped = !!centerRef && !!group?.id;
  const layout = useQuery(
    centerRef
      ? q.graph({ ...around, author: grouped ? "all" : author })
      : q.overview({ project, ...scope, crystal }),
  );
  const narrow = grouped && author !== "all" && !!layout.data?.truncated;
  const filtered = useQuery({ ...q.graph({ ...around, author }), enabled: narrow });
  return narrow ? filtered : layout;
}

/** Окно карты (разд. 4.4): одно на главной, в записи и в проверке — отличается только центром. */
const mapSelections = new Map<string, string[]>();
export function MemoryMap(props: MemoryMapProps) {
  const { t, i18n } = useTranslation();
  const partialNoteId = useId();
  const identity = useQuery(q.session());
  const owner = ownerKey(identity.data?.base, identity.data?.agent);
  const selectionKey = JSON.stringify([
    owner,
    props.centerRef,
    props.project,
    props.crystal,
    window.history.state?.__TSR_key,
    location.pathname,
  ]);
  const [picked, setPicked] = useState<{ key: string; ids: string[] } | null>(null);
  const picks = (picked?.key === selectionKey ? picked.ids : mapSelections.get(selectionKey)) ?? [];
  const [isolated, setIsolated] = useState(false);
  const exactKey = props.exact?.join(",") ?? "";
  const lastExact = useRef("");
  // a new exact set, or the same set on a new history entry, selects again; leaving it ends the isolation
  useEffect(() => {
    const was = lastExact.current;
    lastExact.current = exactKey;
    if (!exactKey) {
      if (was) setIsolated(false);
      return;
    }
    const ids = exactKey.split(",");
    mapSelections.set(selectionKey, ids);
    setPicked({ key: selectionKey, ids });
    setIsolated(true);
  }, [exactKey, selectionKey]);
  const ask = useMutation({
    mutationFn: async (ids: string[]) =>
      data(
        await api.POST("/catalyst/dialogue/context", {
          body: { atoms: ids.map((id) => id.replace(/^atm:/, "")), language: langOf(i18n.language) },
        }),
      ),
    onSuccess: (result) => {
      launchContext(owner, [...previewEntries(result), { kind: "graph", edges: result.edges }]);
      setFull(false);
    },
  });
  const navigate = useNavigate();
  const [ownDepth, setOwnDepth] = useState(props.depth ?? 2);
  const depth = props.onDepthChange ? props.depth : ownDepth;
  const setDepth = props.onDepthChange ?? setOwnDepth;
  const [own, setOwn] = useState<string | null>(null);
  const selected = props.selected !== undefined ? props.selected : own;
  const [folded, fold] = useState<string | null>(null);
  const select = useCallback(
    (id: string | null) => {
      fold(null);
      setOwn(id);
      props.onSelect?.(id);
    },
    [props.onSelect],
  );
  const [full, setFull] = useState(false);
  // Esc leaves full screen wherever the focus is (its own buttons included)
  useEffect(() => {
    if (!full) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // the map itself (focused) handles its own Esc in onKey
      if (e.target === host.current) return;
      e.preventDefault();
      setFull(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [full]);
  const [view, setView] = useState<MapView>(() =>
    props.initialView?.mode === "3d" && !webgl() ? { mode: "2d" } : (props.initialView ?? { mode: "2d" }),
  );
  const three = view.mode === "3d";
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<MapCanvasApi>(null);
  const canvas3D = useRef<Pick<MapCanvasApi, "fit" | "positions" | "view" | "world" | "live">>(null);
  const renderer = three ? canvas3D : canvas;
  useImperativeHandle(props.viewRef, () => () => renderer.current?.view?.() ?? view, [renderer, view]);
  const colors = useMapColors(host);
  const reduced = useReducedMotion();
  const [labelMax] = useLabelMax();
  const graph = useMapGraph({ ...props, depth });
  const [extra, setExtra] = useState<
    {
      node: import("./model").MapNode;
      links: { source: string; target: string; rel: string }[];
    }[]
  >([]);
  // другой центр — новые атомы прошлой карты не тянем
  // biome-ignore lint/correctness/useExhaustiveDependencies: сброс именно при смене центра или проекта
  useEffect(() => setExtra([]), [props.centerRef, props.project]);
  const model = useMemo(() => {
    if (!graph.data) return null;
    const g = graph.data;
    // новые атомы из события «запись создана» вливаются в те же данные
    const nodes = [
      ...g.nodes,
      ...extra.map((x) => ({
        ref: x.node.id,
        label: x.node.label,
        kind_or_class: x.node.kind,
        family: x.node.family,
        status: x.node.status as never,
        pending: false,
        degree: x.node.degree,
        depth: 1,
      })),
    ];
    const edges = [
      ...g.edges,
      ...extra.flatMap((x) => x.links.map((l) => ({ src: l.source, dst: l.target, rel: l.rel }))),
    ];
    return buildMap({ ...g, nodes, edges, total: g.total + extra.length });
  }, [graph.data, extra]);
  // Hidden records keep their place in the layout.
  const hidden = useMemo(
    () => (model ? authorHidden(model, props.author ?? "all") : new Set<string>()),
    [model, props.author],
  );
  // another author scope: the frame fits what stays shown, so a few records never sit as a dot at the side
  const author = useRef(props.author);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the renderer is read at the change, not a trigger
  useEffect(() => {
    if (author.current === props.author) return;
    author.current = props.author;
    renderer.current?.fit();
  }, [props.author]);
  // the visible induced graph: what the owner sees and counts in this scope
  // (the card and its follow action read it; the renderers keep the full map for coordinates)
  const shown = useMemo(() => {
    if (!model) return null;
    if (!hidden.size) return model;
    const nodes = model.nodes.filter((n) => !hidden.has(n.id));
    const links = model.links.filter((l) => !hidden.has(l.source) && !hidden.has(l.target));
    const neighbours = new Map(
      [...model.neighbours].flatMap(([id, set]) =>
        hidden.has(id) ? [] : [[id, new Set([...set].filter((n) => !hidden.has(n)))] as const],
      ),
    );
    return {
      ...model,
      nodes,
      links,
      byId: new Map(nodes.map((n) => [n.id, n])),
      neighbours,
      hubs: hubsOf(nodes),
    };
  }, [model, hidden]);
  // the group's visible part: members on this map and not hidden by the author scope, real links between them
  const selectedIds = picks.filter((id) => shown?.byId.has(id));
  const exact = induced(selectedIds, shown?.links ?? []);
  // an exact set also asks for its records that the overview leaves out (merged, retired or outside the scope)
  const isolatedIds = exactKey && picked?.key === selectionKey ? picks : selectedIds;
  const exactView = useQuery({
    queryKey: ["dialogue-map", owner, isolatedIds],
    enabled: isolated && isolatedIds.length > 0 && identity.data?.owner === true,
    queryFn: async () =>
      data(
        await api.POST("/catalyst/dialogue/context", {
          body: {
            atoms: isolatedIds.map((id) => id.replace(/^atm:/, "")),
            language: langOf(i18n.language),
            map: true,
          },
        }),
      ),
    retry: false,
    gcTime: 0,
  });
  const isolatedModel = useMemo(() => {
    if (!isolated || !graph.data) return null;
    const data = exactView.error ? undefined : exactView.data;
    const degrees = new Map(data?.nodes.map((n) => ["atm:" + n.atom, n.degree]));
    const links = data?.edges ?? [];
    const nodes = graph.data.nodes
      .filter((n) => degrees.has(n.ref))
      .map((n) => ({ ...n, depth: 0, degree: degrees.get(n.ref) ?? 0 }));
    const known = new Set(nodes.map((n) => n.ref));
    // a record the overview leaves out is drawn from the answer: its title, kind and crystal
    for (const node of data?.nodes ?? []) {
      const ref = "atm:" + node.atom;
      if (known.has(ref) || !node.status) continue;
      known.add(ref);
      nodes.push({
        ref,
        label: node.title ?? ref,
        kind_or_class: node.kind ?? "",
        family: "source",
        status: node.status,
        pending: false,
        depth: 0,
        degree: node.degree,
        ...(node.crystal ? { crystal: node.crystal } : {}),
      });
    }
    return buildMap({ ...graph.data, nodes, edges: links, total: nodes.length, truncated: false });
  }, [isolated, graph.data, exactView.data, exactView.error]);
  const missing = isolated && !exactView.error ? (exactView.data?.missing ?? 0) : 0;
  // «Спросить» takes what is drawn: the isolated exact set, or the selection on the overview
  const asked = isolated && isolatedModel ? isolatedModel.nodes.map((n) => n.id) : selectedIds;
  const group = useMemo(() => {
    const g = props.group;
    if (!model || !g || g.state !== "active") return undefined;
    const members = new Set([...g.members].filter((id) => model.byId.has(id) && !hidden.has(id)));
    const links = new Set(
      model.links
        .filter(
          (l) => members.has(l.source) && members.has(l.target) && g.links.has(linkKey(l.source, l.target)),
        )
        .map((l) => linkKey(l.source, l.target)),
    );
    return { members, links };
  }, [model, hidden, props.group]);
  // a selected record that the scope hides is no longer selected
  useEffect(() => {
    if (selected && hidden.has(selected)) select(null);
  }, [selected, hidden, select]);
  const activeModel = isolated ? isolatedModel : shown;
  const node = selected ? activeModel?.byId.get(selected) : undefined;
  const card = props.card !== "none" && (props.card !== "floating" || folded !== selected);
  const foldCard = () => {
    fold(selected);
    host.current?.focus({ preventScroll: true });
  };
  const carded = card && !!activeModel && !!node;
  const slim = useWidth() === "slim";
  const aboveCard = slim && props.card === "floating" && carded;
  const hadCard = useRef(false);
  useLayoutEffect(() => {
    hadCard.current = carded;
  }, [carded]);
  const aboveId = aboveCard ? node?.id : null;
  // Both renderers centre on the part of the map left above the card, also after its links unfold.
  useLayoutEffect(() => {
    const map = host.current;
    const panel = map?.parentElement?.querySelector<HTMLElement>(".home__card");
    if (!aboveId || !map || !panel) return;
    const size = () => {
      const covered = panel.offsetHeight + Number.parseFloat(getComputedStyle(panel).bottom);
      map.style.setProperty("--map-covered", `${covered}px`);
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(panel);
    observer.observe(map);
    return () => {
      observer.disconnect();
      map.style.removeProperty("--map-covered");
    };
  }, [aboveId]);
  // выбранный атом — место для «N»: запись о ней
  useEffect(() => {
    placeStore.setMapNode(node ? { ref: node.id, label: node.label } : null);
  }, [node]);
  useEffect(() => () => placeStore.setMapNode(null), []);
  const vocab = useKindVocab();

  useEffect(() => {
    if (!props.onSummary) return;
    if (!activeModel) {
      props.onSummary(null);
      return;
    }
    props.onSummary({
      atoms: activeModel.nodes.length,
      links: activeModel.links.length,
      truncated: activeModel.truncated,
      isolated,
    });
  }, [activeModel, isolated, props.onSummary]);

  // вспышка нового атома по событию части D
  useEffect(
    () =>
      mapBus.on((d) => {
        if (!model) return;
        if (!d.links.some((l) => model.byId.has(l.source) || model.byId.has(l.target))) return;
        setExtra((x) => [...x, d]);
        select(d.node.id);
      }),
    [model, select],
  );

  useEffect(() => mapBus.onRetract((id) => setExtra((x) => x.filter((e) => e.node.id !== id))), []);

  // ручка для e2e — только в сборке с моками или в сборке e2e службы (VITE_E2E_HANDLE)
  useEffect(() => {
    if (!(import.meta.env.VITE_MOCK || import.meta.env.VITE_E2E_HANDLE) || !model) return;
    (window as unknown as { __amemoMap?: object }).__amemoMap = {
      screen: (id: string) => canvas.current?.screen(id) ?? null,
      positions: (ids: string[]) => Object.fromEntries(renderer.current?.positions(ids) ?? []),
      count: () => model.nodes.length,
      hidden: () => [...hidden],
      group: () => ({ members: [...(group?.members ?? [])], links: [...(group?.links ?? [])] }),
      emit: mapBus.emit,
      world: (ids: string[]) => Object.fromEntries(renderer.current?.world(ids) ?? []),
      live: () => renderer.current?.live() ?? { running: false, scope: 0 },
    };
  }, [model, hidden, group, renderer]);

  const open = useCallback((id: string) => navigate(recordPath(id)), [navigate]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!activeModel || e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      const visible = (id: string | null | undefined) => (id && activeModel.byId.has(id) ? id : null);
      const from = visible(selected) ?? visible(activeModel.center) ?? mostConnected(activeModel.nodes);
      if (!from) return;
      if (!visible(selected)) return select(from);
      // arrows follow only visible links: a hidden record is never reached from the keyboard
      const neighbours = new Set(
        [...(activeModel.neighbours.get(from) ?? [])].filter((id) => !hidden.has(id)),
      );
      if (!neighbours.size || !renderer.current) return;
      const pos = renderer.current.positions([from, ...neighbours]);
      const next = arrowNeighbour(from, neighbours, pos, e.key);
      if (next) {
        select(next);
        if (!aboveCard) canvas.current?.focus(next);
      }
    } else if (e.key === "Enter" && selected) {
      e.preventDefault();
      open(selected);
    } else if (e.key === "Escape") {
      if (full) setFull(false);
      else select(null);
    } else if (shortcuts.depth.some((key) => key.code === e.code)) {
      setDepth(Number(e.code.slice(-1)));
    } else if (e.code === shortcuts.record.code && selected) {
      e.preventDefault();
      e.stopPropagation();
      placeStore.openQuick(true);
    } else if (e.code === shortcuts.screen.code) {
      setFull((f) => !f);
    }
  };

  const announce = node
    ? t("map.announce", {
        kind: kindLabel(vocab.data, node.kind, i18n.language),
        label: node.label,
        degree: node.degree,
      })
    : "";

  // Names the map for positions kept until reload: overview with its filters, or a neighbourhood with its depth.
  const sessionKey = JSON.stringify([
    props.centerRef ?? null,
    props.centerRef ? depth : null,
    props.project ?? null,
    props.centerRef ? null : (props.scope ?? null),
    props.crystal ?? null,
  ]);

  const body = graph.isPending ? (
    <div className="memory-map__skeleton" role="status" aria-label={t("region.loading")} />
  ) : graph.isError ? (
    <div className="memory-map__msg">
      <RegionState state="error" message={readError(graph.error)} retry={() => graph.refetch()} />
    </div>
  ) : !model?.nodes.length ? (
    <p className="memory-map__msg memory-map__empty">{t("map.empty")}</p>
  ) : !colors ? null : (
    <Suspense fallback={<div className="memory-map__skeleton" />}>
      {three ? (
        <Map3D
          ref={canvas3D}
          initialCamera={view === props.initialView && view.mode === "3d" ? view.camera : undefined}
          model={isolatedModel ?? model}
          selected={selected}
          hidden={hidden}
          group={group}
          colors={colors}
          reducedMotion={reduced}
          onSelect={select}
          onOpen={open}
          sessionKey={sessionKey}
        />
      ) : (
        <MapCanvas
          ref={canvas}
          initialCamera={view === props.initialView && view.mode === "2d" ? view.camera : undefined}
          model={isolatedModel ?? model}
          selected={selected}
          hidden={hidden}
          group={group}
          colors={colors}
          reducedMotion={reduced}
          onSelect={select}
          onOpen={open}
          aboveCard={aboveCard}
          labelModel={activeModel ?? model}
          labelMax={labelMax}
          sessionKey={sessionKey}
          shapes={props.plan?.shapes}
        />
      )}
    </Suspense>
  );

  return (
    <div className="memory-map-window" data-full={full || undefined}>
      <div
        ref={host}
        className="memory-map"
        style={{ height: full ? undefined : props.height }}
        role="application"
        aria-roledescription={t("map.role")}
        aria-describedby={activeModel?.truncated ? partialNoteId : undefined}
        aria-label={
          props.label ??
          (model
            ? t("map.label", {
                records: t("home.records", { count: activeModel?.nodes.length ?? 0 }),
                links: t("map.links", { count: activeModel?.links.length ?? 0 }),
              })
            : t("map.name"))
        }
        // biome-ignore lint/a11y/noNoninteractiveTabindex: карта — приложение внутри страницы, управляется с клавиатуры
        tabIndex={0}
        onKeyDown={onKey}
      >
        {body}
        {/* an author scope with no records of its own: say so over the kept layout, not an empty canvas */}
        {!!model?.nodes.length && shown && !shown.nodes.length && (
          <p className="memory-map__msg" role="status">
            {t(
              props.author === "keeper"
                ? "map.empty_keeper"
                : props.author === "agents"
                  ? "map.empty_agents"
                  : "map.empty_scope",
            )}
          </p>
        )}
        <div className="memory-map__tools">
          {props.plan && activeModel && <CrystalLegend plan={props.plan} nodes={activeModel.nodes} />}
          <div className="memory-map__bar">
            {identity.data?.owner && node && (
              <Button
                size="sm"
                variant="ghost"
                className="memory-map__btn"
                aria-pressed={picks.includes(node.id)}
                onPress={() => {
                  const ids = picks.includes(node.id)
                    ? picks.filter((id) => id !== node.id)
                    : [...picks, node.id];
                  mapSelections.set(selectionKey, ids);
                  setPicked({ key: selectionKey, ids });
                  if (!ids.length) setIsolated(false);
                }}
              >
                {t("dialogue.select")}
              </Button>
            )}
            {identity.data?.owner && (selectedIds.length > 0 || isolated) && (
              <>
                <button type="button" aria-pressed={isolated} onClick={() => setIsolated(!isolated)}>
                  {t("map.selected_only")}
                </button>
                {asked.length > 0 && (
                  <button
                    type="button"
                    disabled={ask.isPending}
                    onClick={() => ask.mutate(isolated && isolatedModel ? asked : exact.ids)}
                  >
                    {t("dialogue.ask")} ({asked.length})
                  </button>
                )}
              </>
            )}
            {isolated && missing > 0 && (
              <span role="status">{t("map.exact_missing", { count: missing })}</span>
            )}
            {(ask.error || (isolated && exactView.error)) && (
              <span role="alert">{errorText(ask.error ?? exactView.error, t("chat.offline"))}</span>
            )}
            {(props.centerRef || props.showDepth) && (
              <ToggleButtonGroup
                size="sm"
                selectionMode="single"
                disallowEmptySelection
                selectedKeys={new Set([String(depth)])}
                onSelectionChange={(k) => {
                  setIsolated(false);
                  setDepth(Number([...k][0] ?? 2));
                }}
                aria-label={t("map.depth")}
                className="memory-map__depth"
              >
                {["1", "2", "3"].map((d, i) => (
                  <ToggleButton key={d} id={d} aria-label={`${t("map.depth")} ${d}`}>
                    <SelectionIndicator className="memory-map__mark" />
                    {i > 0 && <ToggleButtonGroup.Separator />}
                    {d}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="memory-map__btn"
              aria-pressed={three}
              isDisabled={!three && !webgl()}
              aria-label={webgl() ? t("map.three") : t("map.three_off")}
              onPress={() => setView({ mode: three ? "2d" : "3d" })}
            >
              3D
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="memory-map__btn"
              isDisabled={!model?.nodes.length}
              onPress={() => renderer.current?.fit()}
              aria-label={t("map.fit")}
            >
              <Icon name="fit" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="memory-map__btn"
              aria-pressed={full}
              onPress={() => setFull((f) => !f)}
              aria-label={full ? t("map.close") : t("map.full")}
            >
              <Icon name={full ? "cross" : "expand"} />
            </Button>
          </div>
        </div>
        {props.group && <MoleculeBadge highlight={props.group} shown={group?.members.size ?? 0} />}
        {activeModel?.truncated && (
          <p id={partialNoteId} className="memory-map__note">
            {t("map.truncated", { shown: activeModel.nodes.length, count: activeModel.total })}
          </p>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
      {card && activeModel && node && (
        <MapCard
          key={node.id}
          node={node}
          model={activeModel}
          after={hadCard}
          onFold={props.card === "floating" ? foldCard : undefined}
          onAround={props.onAround}
          onFollow={(id) => {
            select(id);
            if (!aboveCard) canvas.current?.focus(id);
            host.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}
