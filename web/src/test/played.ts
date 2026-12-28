import { onTestFinished } from "vitest";

/** jsdom has no Web Animations: what the page plays from now on, until the end of the test. how: the mode of the motion
 * on <html> (styles/move.css), and nothing there is the full one. */
export function watchPlays(how?: "fade" | "still") {
  const played: { el: HTMLElement; from: Keyframe; ms: number }[] = [];
  Object.assign(Element.prototype, {
    animate(this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
      played.push({ el: this, from: frames[0] ?? {}, ms: Number(timing.duration) });
      return { cancel() {} };
    },
  });
  const root = document.documentElement;
  const was = root.dataset.move;
  if (how) root.dataset.move = how;
  onTestFinished(() => {
    delete (Element.prototype as Partial<Element>).animate;
    if (was) root.dataset.move = was;
    else delete root.dataset.move;
  });
  return played;
}
