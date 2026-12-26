// Карта в 3D: 3d-force-graph (WebGL) — отдельный ленивый кусок, только по переключателю «3D».
import ForceGraph3D, { type LinkObject } from "3d-force-graph";
import { type Ref, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { mapMaterialColors } from "./colors";
import { fillPositions, placeMap, restLength } from "./layout";
import type { MapCanvasApi, MapCanvasProps } from "./MapCanvas";
import { POINT_RADIUS } from "./model";
import { LivePhysics, recallPositions, rememberPositions } from "./physics";
import type { Camera3D } from "./view";

type Graph = InstanceType<typeof ForceGraph3D>;

type N = {
  id: string;
  label: string;
  family: "source" | "work" | "object";
  r: number;
  x?: number;
  y?: number;
  z?: number;
};

const idOf = (e: unknown) => (typeof e === "object" && e ? (e as { id: string }).id : String(e));

// Inspect the frustum periodically while the force layout is growing. Reuse
// one vector and stop at the first point entering the outer 10% of the view.
function nearFrameEdge(fg: Graph) {
  const camera = fg.camera();
  const point = camera.position.clone();
  return fg.graphData().nodes.some(({ x, y, z }) => {
    if (x == null || y == null || z == null) return false;
    point.set(x, y, z).project(camera);
    return Math.max(Math.abs(point.x), Math.abs(point.y)) > 0.8 || Math.abs(point.z) > 1;
  });
}

function focusNode(fg: Graph, node: N, duration: number) {
  const { x, y, z } = node;
  if (x == null || y == null || z == null) return false;
  const radius = Math.hypot(x, y, z);
  const k = 1 + 90 / (radius || 1);
  fg.cameraPosition({ x: x * k, y: y * k, z: radius ? z * k : 90 }, { x, y, z }, duration);
  return true;
}

export default function Map3D(
  p: Omit<MapCanvasProps, "onHover" | "initialCamera"> & {
    ref?: Ref<Pick<MapCanvasApi, "fit" | "positions" | "view" | "world" | "live">>;
    initialCamera?: Camera3D;
  },
) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef(p);
  live.current = p;
  const g = useRef<Graph | null>(null);
  const nodes = useRef(new Map<string, N>());
  const userCamera = useRef(false);
  const frameIndex = useRef<number | null>(0);
  const pendingFocus = useRef<string | null>(null);
  const pendingCamera = useRef(p.initialCamera);
  const physics = useRef<LivePhysics | null>(null);
  const colors = useMemo(() => mapMaterialColors(p.colors), [p.colors]);
  const fitGraph = useCallback((mode: "manual" | "growing" | "settled" = "manual") => {
    if (mode === "manual") {
      userCamera.current = true;
      pendingFocus.current = null;
    }
    const fg = g.current;
    if (!fg?.width() || !fg.height()) return;
    const count = fg.graphData().nodes.length;
    if (!count) return;
    // У одиночного атома ограничиваем диаметр в кадре примерно до 24 px.
    const fitPadding =
      count === 1
        ? Math.max(0, (fg.height() - 24) / 2)
        : Math.min(40, Math.min(fg.width(), fg.height()) * 0.15);
    // zoomToFit читает мировые матрицы; при reduced motion первый кадр ещё мог не отрисоваться.
    if (mode === "manual") fg.scene().updateMatrixWorld(true);
    const padding = mode === "growing" && count > 1 ? fg.height() * 0.2 : fitPadding;
    // what an author scope hides keeps its place but does not widen the frame
    fg.zoomToFit(mode === "manual" && !live.current.reducedMotion ? 600 : 0, padding, (node) => {
      return !live.current.hidden?.has((node as N).id);
    });
  }, []);
  useImperativeHandle(
    p.ref,
    () => ({
      view() {
        if (pendingCamera.current) return { mode: "3d", camera: pendingCamera.current };
        const fg = g.current;
        if (!fg) return { mode: "3d" };
        const { x, y, z } = fg.cameraPosition();
        const { target } = fg.controls() as { target: Camera3D["target"] };
        return {
          mode: "3d",
          camera: { eye: { x, y, z }, target: { x: target.x, y: target.y, z: target.z } },
        };
      },
      fit: fitGraph,
      positions(ids) {
        const points = new Map<string, { x: number; y: number }>();
        const fg = g.current;
        if (!fg) return points;
        for (const id of ids) {
          const n = nodes.current.get(id);
          if (n?.x == null || n.y == null || n.z == null) continue;
          const screen = fg.graph2ScreenCoords(n.x, n.y, n.z);
          if (Number.isFinite(screen.x) && Number.isFinite(screen.y)) points.set(id, screen);
        }
        return points;
      },
      world(ids) {
        const points = new Map<string, { x: number; y: number; z: number }>();
        for (const id of ids) {
          const n = nodes.current.get(id);
          if (n?.x != null && n.y != null) points.set(id, { x: n.x, y: n.y, z: n.z ?? 0 });
        }
        return points;
      },
      live() {
        return { running: physics.current?.running ?? false, scope: physics.current?.scope ?? 0 };
      },
    }),
    [fitGraph],
  );

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let settled = false;
    const fg = new ForceGraph3D(el, { controlType: "orbit" })
      .width(el.clientWidth)
      .height(el.clientHeight)
      .backgroundColor("rgba(0,0,0,0)")
      .showNavInfo(false)
      .nodeId("id")
      .nodeLabel((n: object) => (n as N).label)
      .nodeVal((node: object) => {
        // The library takes the cube root of nodeVal: the sphere's diameter follows the record's radius.
        return (node as N).r ** 3 / POINT_RADIUS;
      })
      .nodeRelSize(2)
      .linkOpacity(1) // Alpha comes from the link color, including dimmed and selected states.
      .nodeOpacity(1)
      .nodeResolution(16)
      .onNodeClick((n: object) => live.current.onSelect((n as N).id))
      .onBackgroundClick(() => live.current.onSelect(null))
      .onEngineTick(() => {
        settled = false;
      })
      .onEngineStop(() => {
        settled = true;
      });
    // Only link springs at the placed lengths remain (see the data effect).
    fg.d3Force("charge", null).d3Force("center", null);
    const link = fg.d3Force("link") as unknown as {
      distance?: (f: (l: { rest?: number }) => number) => void;
    };
    link?.distance?.((l) => l.rest ?? restLength());
    g.current = fg;
    // Live physics (physics.ts). The library's engine stays idle (cooldownTicks 0); a reheat only makes its next
    // frame copy node coordinates to the spheres and links.
    const engine = new LivePhysics({
      dims: 3,
      reducedMotion: () => live.current.reducedMotion,
      onStart: () => fg.cooldownTicks(0),
      onFrame: () => fg.d3ReheatSimulation(),
      onSettle: (all) => {
        fg.d3ReheatSimulation();
        rememberPositions(`3d|${live.current.sessionKey}`, all);
      },
    });
    physics.current = engine;
    fg.onNodeDrag((n: object) => engine.grab((n as N).id)).onNodeDragEnd(() => engine.release());
    const scene = fg.scene();
    const previousBeforeRender = scene.onBeforeRender;
    pendingCamera.current = live.current.initialCamera;
    // Only the render pass has both this tick's mesh transforms and a sized
    // camera. Fit here so even the first painted frame uses the new bounds.
    scene.onBeforeRender = () => {
      const saved = pendingCamera.current;
      if (!saved && !pendingFocus.current && (userCamera.current || frameIndex.current === null)) return;
      // The library publishes graphData before adding its graph group to
      // the scene. Only attached geometry has the world bounds zoomToFit reads.
      if (frameIndex.current === 0 && !scene.children.some((child: object) => "graphData" in child)) return;
      if (saved) {
        fg.cameraPosition(saved.eye, saved.target, 0);
        (fg.controls() as { update(): void }).update();
        fg.camera().updateMatrixWorld();
        pendingCamera.current = undefined;
        pendingFocus.current = null;
        userCamera.current = true;
      }
      if (pendingFocus.current) {
        const node = nodes.current.get(pendingFocus.current);
        if (node && focusNode(fg, node, live.current.reducedMotion ? 0 : 800)) {
          pendingFocus.current = null;
        }
      }
      if (userCamera.current || live.current.selected || frameIndex.current === null) return;
      if (fg.graphData().nodes[0]?.x == null || !fg.width() || !fg.height()) return;
      const frame = frameIndex.current++;
      if (settled || frame === 0 || (frame % 8 === 0 && nearFrameEdge(fg))) {
        fitGraph(settled ? "settled" : "growing");
        fg.camera().updateMatrixWorld();
      }
      if (settled) frameIndex.current = null;
    };
    const takeCamera = () => {
      pendingCamera.current = undefined;
      pendingFocus.current = null;
      userCamera.current = true;
    };
    el.addEventListener("pointerdown", takeCamera, true);
    el.addEventListener("wheel", takeCamera, { capture: true, passive: true });
    const ro = new ResizeObserver(() => fg.width(el.clientWidth).height(el.clientHeight));
    ro.observe(el);
    return () => {
      scene.onBeforeRender = previousBeforeRender;
      ro.disconnect();
      el.removeEventListener("pointerdown", takeCamera, true);
      el.removeEventListener("wheel", takeCamera, true);
      engine.stop();
      physics.current = null;
      fg._destructor();
      g.current = null;
    };
  }, [fitGraph]);

  useEffect(() => {
    const fg = g.current;
    if (!fg) return;
    frameIndex.current = 0;
    // The map is placed from its links (placeMap) and rests as placed;
    // records already shown keep their place.
    fg.warmupTicks(0).cooldownTicks(0);
    const prev = nodes.current;
    const graphNodes: N[] = p.model.nodes.map((n) => {
      const old = prev.get(n.id);
      return { ...n, x: old?.x, y: old?.y, z: old?.z };
    });
    recallPositions(`3d|${p.sessionKey}`, graphNodes);
    if (graphNodes.some((n) => n.x == null || n.z == null)) {
      // WebGL's y points up, the 2D canvas's down: mirror y so both views read alike.
      const placed = new Map([...placeMap(p.model, 3)].map(([id, q]) => [id, { ...q, y: -q.y }]));
      fillPositions(graphNodes, placed, 3);
    }
    nodes.current = new Map(graphNodes.map((n) => [n.id, n]));
    const links = p.model.links.map((l) => ({
      ...l,
      rest: restLength(nodes.current.get(l.source), nodes.current.get(l.target)),
    }));
    fg.graphData({ nodes: graphNodes, links });
    physics.current?.setGraph(nodes.current, links, p.model.neighbours);
  }, [p.model, p.sessionKey]);

  const { dim, selected, hidden, group } = p;
  // author scope: hidden nodes stay in the layout (same coordinates as All) but are neither drawn nor picked
  useEffect(() => {
    g.current
      ?.nodeVisibility((node) => !hidden?.has((node as N).id))
      .linkVisibility((link) => !hidden?.has(idOf(link.source)) && !hidden?.has(idOf(link.target)));
  }, [hidden]);
  useEffect(() => {
    g.current?.nodeColor((node) => {
      const { id, family } = node as N;
      if (dim.has(id)) return colors.dimNode;
      // group member: accent colour (a sphere has no ring); positions and the camera stay as they are
      return group?.members.has(id) ? colors.groupNode : colors.fam[family];
    });
  }, [dim, group, colors]);

  const linkStyle = useCallback(
    (link: LinkObject) => {
      const source = idOf(link.source);
      const target = idOf(link.target);
      if (dim.has(source) || dim.has(target)) return "dimLink";
      if (group?.links.has(source < target ? `${source}|${target}` : `${target}|${source}`))
        return "groupLink";
      return selected && (source === selected || target === selected) ? "selectedLink" : "link";
    },
    [dim, selected, group],
  );
  useEffect(() => {
    g.current?.linkColor((link) => colors[linkStyle(link)]);
  }, [colors, linkStyle]);
  useEffect(() => {
    g.current?.linkWidth((link) => {
      const style = linkStyle(link);
      return style === "groupLink" ? 1.6 : style === "selectedLink" ? 1.2 : 0;
    });
  }, [linkStyle]);

  useEffect(() => {
    pendingFocus.current = p.selected;
    if (p.selected) userCamera.current = true;
  }, [p.selected]);

  return <div ref={box} className="memory-map__canvas" />;
}
