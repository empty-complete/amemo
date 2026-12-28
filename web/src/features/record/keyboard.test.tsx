import { act, renderHook } from "@testing-library/react";
import { useKeyboard } from "./keyboard";

/** The part of the page a phone shows; the window itself keeps its height, as on iOS. */
function phone() {
  const view = Object.assign(new EventTarget(), { width: 390, height: 844, offsetTop: 0, scale: 1 });
  vi.stubGlobal("visualViewport", view);
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 844);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("coarse") }));
  return (now: Partial<typeof view>) =>
    act(() => {
      Object.assign(view, now);
      view.dispatchEvent(new Event("resize"));
    });
}
afterEach(() => vi.unstubAllGlobals());

test("the bar of the page goes with what is seen over the keyboard, and back", () => {
  const look = phone();
  const root = document.documentElement;
  const { unmount } = renderHook(() => useKeyboard());
  expect(root).not.toHaveAttribute("data-keyboard");
  look({ height: 430, offsetTop: 120 });
  expect(root).toHaveAttribute("data-keyboard");
  expect(root.style.getPropertyValue("--view-top")).toBe("120px");
  // the bar of the browser alone is no keyboard
  look({ height: 760, offsetTop: 0 });
  expect(root).not.toHaveAttribute("data-keyboard");
  look({ height: 430 });
  unmount();
  expect(root).not.toHaveAttribute("data-keyboard");
});
