import type { PanelFrame } from "./engine";
import { fakeEngine } from "./fakeEngine";
import type { Frame } from "./geometry";

const FRAME: Frame = {
  width: 1440,
  height: 900,
  top: 56,
  right: 10,
  bottom: 32,
  left: 64,
  windowRadius: 24,
  joinRadius: 20,
};

const SPEC = { edge: "right" as const, offset: 180, length: 420, depth: 380, radius: 24 };

test("opening a panel draws it into the path frame by frame and stops asking for frames when done", () => {
  const { engine, advance, pending } = fakeEngine();
  const paths: string[] = [];
  engine.onPath = (d) => paths.push(d);
  engine.setFrame(FRAME, false);
  expect(paths).toHaveLength(1);
  const frames: PanelFrame[] = [];
  engine.register(
    "p",
    SPEC,
    (f) => frames.push(f),
    () => {},
  );
  engine.set("p", true, { reduced: false });
  expect(pending()).toBe(1);
  for (let i = 0; i < 40 && pending(); i++) advance(16);
  expect(pending()).toBe(0);
  const last = frames[frames.length - 1] as PanelFrame;
  expect(last).toMatchObject({ progress: 1, opacity: 1, moving: false });
  expect(last.full).toEqual({ x: 1430 - 380, y: 56 + 180, width: 380, height: 420 });
  expect(last.clip).toBe("inset(0px 0px 0px 0px round 24px 0px 0px 24px)");
  // контур менялся по ходу и в конце содержит переходы радиусом 20
  expect(new Set(paths).size).toBeGreaterThan(5);
  expect(paths[paths.length - 1]).toContain("A20 20 0 0 1");
});

test("closing reports the end once, so the panel can unmount its content", () => {
  const { engine, advance, pending } = fakeEngine();
  engine.setFrame(FRAME, false);
  const closed = vi.fn();
  engine.register("p", SPEC, () => {}, closed);
  engine.set("p", true, { reduced: false });
  while (pending()) advance(16);
  engine.set("p", false, { reduced: false });
  while (pending()) advance(16);
  expect(closed).toHaveBeenCalledTimes(1);
});

test("a frozen progress draws once and asks for no frames", () => {
  const { engine, pending } = fakeEngine();
  engine.setFrame(FRAME, false);
  const frames: PanelFrame[] = [];
  engine.register(
    "p",
    SPEC,
    (f) => frames.push(f),
    () => {},
  );
  engine.set("p", true, { reduced: false, fixed: 0.5 });
  expect(pending()).toBe(0);
  expect(frames[frames.length - 1]?.clip).toBe("inset(105px 0px 105px 190px round 24px 0px 0px 24px)");
  expect(frames[frames.length - 1]?.shift).toEqual({ x: 190, y: 105 });
});

test("in a narrow window every panel becomes a sheet from the bottom across the whole width", () => {
  const { engine } = fakeEngine();
  const narrow: Frame = { ...FRAME, width: 390, height: 844, left: 0, right: 0 };
  engine.setFrame(narrow, true);
  const frames: PanelFrame[] = [];
  engine.register(
    "p",
    SPEC,
    (f) => frames.push(f),
    () => {},
  );
  engine.set("p", true, { reduced: false, fixed: 1 });
  const full = frames[frames.length - 1]?.full;
  // правая панель в узком окне — лист на всю высоту окна содержимого, но не больше 85 %
  expect(full).toEqual({ x: 0, y: 56 + 756 - 756 * 0.85, width: 390, height: 756 * 0.85 });
});

test("unregistering a panel removes it from the path", () => {
  const { engine } = fakeEngine();
  let path = "";
  engine.onPath = (d) => {
    path = d;
  };
  engine.setFrame(FRAME, false);
  const frameOnly = path;
  const off = engine.register(
    "p",
    SPEC,
    () => {},
    () => {},
  );
  engine.set("p", true, { reduced: false, fixed: 1 });
  expect(path).not.toBe(frameOnly);
  off();
  expect(path).toBe(frameOnly);
});

test("the engine counts how long the path takes", () => {
  const { engine } = fakeEngine();
  engine.setFrame(FRAME, false);
  expect(engine.stats.frames).toBe(1);
  expect(engine.stats.maxMs).toBeGreaterThanOrEqual(0);
  expect(engine.stats.maxMs).toBeLessThan(5);
});
