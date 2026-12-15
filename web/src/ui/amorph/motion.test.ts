import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CURVES, cubicBezier, DURATIONS, opacityAt, PanelClock } from "./motion";

test("cubic-bezier: ends at 0 and 1, linear curve is identity, the shape curve overshoots a little", () => {
  const linear = cubicBezier([0, 0, 1, 1]);
  for (const t of [0, 0.1, 0.25, 0.5, 0.9, 1]) expect(linear(t)).toBeCloseTo(t, 5);
  const shape = cubicBezier(CURVES.shape);
  expect(shape(0)).toBe(0);
  expect(shape(1)).toBe(1);
  let peak = 0;
  for (let i = 0; i <= 200; i++) peak = Math.max(peak, shape(i / 200));
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThan(1.1);
  // ease-out: к середине времени форма почти раскрыта
  expect(shape(0.5)).toBeGreaterThan(0.85);
  // стандартная кривая монотонна и без перелёта
  const std = cubicBezier(CURVES.standard);
  let prev = 0;
  for (let i = 1; i <= 100; i++) {
    const v = std(i / 100);
    expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
    expect(v).toBeLessThanOrEqual(1 + 1e-9);
    prev = v;
  }
});

test("durations and curves are the same in the CSS tokens and in the script", () => {
  const css = readFileSync(resolve(process.cwd(), "src/styles/amorph.css"), "utf8");
  const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  for (const [k, ms] of Object.entries(DURATIONS)) expect(css).toContain(`--am-dur-${kebab(k)}: ${ms}ms;`);
  for (const [k, c] of Object.entries(CURVES))
    expect(css).toContain(`--am-ease-${kebab(k)}: cubic-bezier(${c.join(", ")});`);
});

test("opening: the shape grows over 500 ms, the content shows after 100 ms over 200 ms", () => {
  const c = new PanelClock();
  c.target(1, 1000, false);
  expect(c.state(1000)).toEqual({ progress: 0, opacity: 0, moving: true });
  expect(c.state(1100).opacity).toBe(0);
  const mid = c.state(1250);
  expect(mid.progress).toBeGreaterThan(0.5);
  expect(mid.opacity).toBeGreaterThan(0);
  expect(mid.opacity).toBeLessThan(1);
  expect(c.state(1500)).toEqual({ progress: 1, opacity: 1, moving: false });
});

test("closing mid-opening starts from where the panel is: no jump", () => {
  const c = new PanelClock();
  c.target(1, 0, false);
  const at = c.state(120);
  c.target(0, 120, false);
  const after = c.state(120);
  expect(after.progress).toBeCloseTo(at.progress, 9);
  expect(after.opacity).toBeCloseTo(at.opacity, 9);
  expect(c.state(120 + DURATIONS.shape)).toEqual({ progress: 0, opacity: 0, moving: false });
});

test("asking for the state it is already in or moving to changes nothing", () => {
  const c = new PanelClock();
  c.target(0, 0, false);
  expect(c.state(0).moving).toBe(false);
  c.target(1, 0, false);
  c.target(1, 200, false);
  expect(c.state(500).progress).toBe(1);
});

test("reduced motion: no growth; the panel is full at once and the content fades in and out in 150 ms", () => {
  const c = new PanelClock();
  c.target(1, 0, true);
  expect(c.state(0).progress).toBe(1);
  expect(c.state(75).opacity).toBeCloseTo(0.5);
  expect(c.state(150)).toEqual({ progress: 1, opacity: 1, moving: false });
  c.target(0, 200, true);
  expect(c.state(275)).toMatchObject({ progress: 1, moving: true });
  expect(c.state(275).opacity).toBeCloseTo(0.5);
  expect(c.state(350)).toEqual({ progress: 0, opacity: 0, moving: false });
});

test("a frozen progress (screenshots) stays put and ignores open and close", () => {
  const c = new PanelClock();
  c.freeze(0.5);
  c.target(0, 0, false);
  expect(c.state(10_000)).toEqual({ progress: 0.5, opacity: opacityAt(0.5), moving: false });
  expect(opacityAt(0)).toBe(0);
  expect(opacityAt(1)).toBe(1);
});
