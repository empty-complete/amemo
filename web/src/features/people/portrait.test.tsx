// The drawing of the portrait: it runs only while somebody can see it live; else one finished picture stands.
import { act, render } from "@testing-library/react";
import { resetCanvas2DProbe, setEffectsChoice } from "../../ui/motion/effects";
import { fieldOf } from "./passField";
import { usePortrait } from "./portrait";

const FIELD = fieldOf("jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0");
const puts = vi.fn();
const frames: FrameRequestCallback[] = [];
let near: (seen: boolean) => void = () => undefined;

function Portrait({ shut = false }: { shut?: boolean }) {
  const { canvas } = usePortrait(FIELD, shut);
  return <canvas ref={canvas} />;
}
/** The browser asks for the frames that wait, 50 ms later. */
let at = 0;
const tick = () =>
  act(() => {
    at += 50;
    for (const f of frames.splice(0)) f(at);
  });

beforeEach(() => {
  at = 1000;
  frames.length = 0;
  puts.mockClear();
  setEffectsChoice("all");
  resetCanvas2DProbe(true);
  const image = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    createImageData: image,
    putImageData: puts,
  } as unknown as null);
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => frames.splice(0));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(done: (seen: { isIntersecting: boolean }[]) => void) {
        near = (seen) => act(() => done([{ isIntersecting: seen }]));
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  setEffectsChoice("system");
  resetCanvas2DProbe(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("it draws while the front is in sight, and asks for no frame out of sight or on the back", () => {
  const { rerender } = render(<Portrait />);
  tick();
  tick();
  const live = puts.mock.calls.length;
  expect(live).toBeGreaterThan(1);
  near(false);
  expect(frames).toHaveLength(0);
  near(true);
  tick();
  expect(puts.mock.calls.length).toBeGreaterThan(live);
  rerender(<Portrait shut />);
  expect(frames).toHaveLength(0);
});

test.each(["calm", "off"] as const)("effects «%s»: one finished picture and no clock", (choice) => {
  setEffectsChoice(choice);
  render(<Portrait />);
  expect(puts).toHaveBeenCalledTimes(1);
  expect(frames).toHaveLength(0);
});
