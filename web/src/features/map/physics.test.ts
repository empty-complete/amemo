import { PLACE_SPACING } from "./layout";
import {
  forgetPositions,
  LIVE_ALL,
  LIVE_CAP,
  type LiveNode,
  LivePhysics,
  liveScope,
  recallPositions,
  rememberPositions,
  SETTLE_MS,
} from "./physics";

const at = (id: string, x: number, y: number): LiveNode => ({ id, x, y });

function rig(nodes: LiveNode[], links: [string, string][], reduced = false) {
  let clock = 0;
  let pending: (() => void) | null = null;
  const settled: number[] = [];
  const physics = new LivePhysics({
    dims: 2,
    reducedMotion: () => reduced,
    onStart: () => {},
    onFrame: () => {},
    onSettle: () => settled.push(clock),
    frame: (step) => {
      pending = step;
      return 1;
    },
    cancelFrame: () => {
      pending = null;
    },
    now: () => clock,
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const neighbours = new Map(nodes.map((n) => [n.id, new Set<string>()]));
  for (const [a, b] of links) {
    neighbours.get(a)?.add(b);
    neighbours.get(b)?.add(a);
  }
  physics.setGraph(
    byId,
    links.map(([source, target]) => ({ source, target, rest: PLACE_SPACING })),
    neighbours,
  );
  const frames = (count: number) => {
    let ran = 0;
    while (ran < count && pending) {
      const step = pending as () => void;
      pending = null;
      clock += 16;
      step();
      ran++;
    }
    return ran;
  };
  return { physics, byId, frames, settled, clock: () => clock };
}

const node = (r: ReturnType<typeof rig>, id: string) =>
  r.byId.get(id) ?? at("missing", Number.NaN, Number.NaN);
const hold = (n: LiveNode, x: number, y: number) => {
  // what force-graph's drag handler does on every pointer move
  n.fx = x;
  n.fy = y;
  n.x = x;
  n.y = y;
};
const letGo = (n: LiveNode) => {
  n.fx = undefined;
  n.fy = undefined;
};
const filler = (count: number) => Array.from({ length: count }, (_, i) => at(`far${i}`, 1000 + 40 * i, 1000));

test("nothing moves until a record is dragged", () => {
  const r = rig([at("a", 0, 0), at("b", 18, 0)], [["a", "b"]]);
  expect(r.frames(100)).toBe(0);
  expect(r.physics.running).toBe(false);
  expect(node(r, "b")).toMatchObject({ x: 18, y: 0 });
});

test("a dragged record pulls its neighbour and pushes a record in the way", () => {
  const r = rig([at("a", 0, 0), at("b", 18, 0), at("c", 0, 3), ...filler(40)], [["a", "b"]]);
  r.physics.grab("a");
  expect(r.physics.running).toBe(true);
  expect(r.physics.scope).toBe(43); // a small map moves as a whole
  for (let i = 0; i < 30; i++) {
    hold(node(r, "a"), -40, 0);
    r.frames(1);
  }
  expect(node(r, "b").x ?? 0).toBeLessThan(0);
  expect(Math.hypot((node(r, "c").x ?? 0) - 0, (node(r, "c").y ?? 0) - 3)).toBeGreaterThan(2);
});

test("a released record is free and the map settles within SETTLE_MS, then stops", () => {
  const r = rig([at("a", 0, 0), at("b", 18, 0)], [["a", "b"]]);
  r.physics.grab("a");
  hold(node(r, "a"), -100, 0);
  r.frames(2);
  letGo(node(r, "a"));
  r.physics.release();
  const releasedAt = r.clock();
  const x = node(r, "a").x ?? 0;
  r.frames(5);
  expect(node(r, "a").x ?? 0).toBeGreaterThan(x); // the spring pulls it back towards b: not pinned
  r.frames(1000);
  expect(r.settled).toHaveLength(1);
  expect((r.settled[0] ?? Number.POSITIVE_INFINITY) - releasedAt).toBeLessThanOrEqual(SETTLE_MS + 16);
  expect(r.physics.running).toBe(false);
  expect(r.physics.scope).toBe(0);
  const rest = { ...node(r, "b") };
  expect(r.frames(100)).toBe(0);
  expect(node(r, "b")).toEqual(rest);
});

test("on a large map only the dragged record and two hops move; the rest stays exactly in place", () => {
  const chain = Array.from({ length: LIVE_ALL + 100 }, (_, i) => at(`n${i}`, PLACE_SPACING * i, 0));
  const links = chain.slice(1).map((n, i): [string, string] => [`n${i}`, n.id]);
  const r = rig(chain, links);
  r.physics.grab("n0");
  expect(r.physics.scope).toBe(3);
  for (let i = 0; i < 20; i++) {
    hold(node(r, "n0"), -40, 0);
    r.frames(1);
  }
  expect(node(r, "n1").x ?? 0).toBeLessThan(PLACE_SPACING);
  expect(node(r, "n3")).toMatchObject({ x: 3 * PLACE_SPACING, y: 0 });
  expect(node(r, "n10")).toMatchObject({ x: 10 * PLACE_SPACING, y: 0 });
});

test("with reduced motion nothing animates: the map relaxes at once on release", () => {
  const r = rig([at("a", 0, 0), at("b", 18, 0)], [["a", "b"]], true);
  r.physics.grab("a");
  hold(node(r, "a"), -60, 0);
  expect(r.frames(10)).toBe(0);
  expect(node(r, "b").x).toBe(18);
  letGo(node(r, "a"));
  r.physics.release();
  expect(r.settled).toHaveLength(1);
  expect(r.physics.running).toBe(false);
  expect(node(r, "b").x ?? 0).toBeLessThan(18);
});

test("the drag scope: all records on small maps, two hops capped on large ones", () => {
  const ring = new Map([
    ["a", new Set(["b"])],
    ["b", new Set(["a", "c"])],
    ["c", new Set(["b", "d"])],
    ["d", new Set(["c"])],
  ]);
  expect(liveScope(ring, "a", LIVE_ALL)).toBeNull();
  expect(liveScope(ring, "a", LIVE_ALL + 1)).toEqual(new Set(["a", "b", "c"]));
  const hub = new Map<string, Set<string>>([["hub", new Set()]]);
  for (let i = 0; i < 2000; i++) {
    hub.get("hub")?.add(`leaf${i}`);
    hub.set(`leaf${i}`, new Set(["hub"]));
  }
  const scope = liveScope(hub, "hub", 2001);
  expect(scope?.size).toBe(LIVE_CAP);
  expect(scope?.has("hub")).toBe(true);
});

test("a settled map's positions come back for the same map in this session only", () => {
  forgetPositions();
  rememberPositions("2d|overview", [at("a", 5, 6), at("b", 7, 8)]);
  const fresh: LiveNode[] = [{ id: "a" }, { id: "b", x: 1, y: 1 }, { id: "c" }];
  recallPositions("2d|overview", fresh);
  expect(fresh).toEqual([{ id: "a", x: 5, y: 6, vx: 0, vy: 0 }, { id: "b", x: 1, y: 1 }, { id: "c" }]);
  const other: LiveNode[] = [{ id: "a" }];
  recallPositions("3d|overview", other);
  expect(other).toEqual([{ id: "a" }]);
  forgetPositions();
});
