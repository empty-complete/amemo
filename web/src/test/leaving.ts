import { act } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";

/** jsdom runs no transitions, so what closes is gone at once. After this call a part that leaves (data-exiting) stays
 * until the test says `done()`, as it does in a browser while its transition runs. */
export function holdLeaving(leaves = (el: Element) => el.hasAttribute("data-exiting")) {
  const ends: (() => void)[] = [];
  const spy = vi.spyOn(Element.prototype, "getAnimations").mockImplementation(function (this: Element) {
    if (!leaves(this)) return [];
    const finished = new Promise<void>((end) => ends.push(end));
    return [{ playState: "running", finished } as unknown as Animation];
  });
  onTestFinished(() => spy.mockRestore());
  return {
    done: () =>
      act(async () => {
        for (const end of ends.splice(0)) end();
      }),
  };
}
