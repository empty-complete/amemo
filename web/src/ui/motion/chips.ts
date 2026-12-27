// The chips of a field move softly: a new one opens from .96, a removed one fades where it stood, the others
// slide to their places and the field grows. Only the look: every chip is in its place for the pointer and
// the keyboard at once. The easings are the tokens of styles/move.css, or the app's one curve without them.
import { effectsLevel } from "./effects";

type Place = { left: number; top: number };

/** «move»: everything; «fade»: opacity only (the system asks for less motion); «still»: nothing. */
export function motion(): "move" | "fade" | "still" {
  const set = document.documentElement.dataset.move;
  if (set) return set === "fade" || set === "still" ? set : "move";
  if (effectsLevel() === "off") return "still";
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "fade" : "move";
}

export function play(el: HTMLElement, frames: Keyframe[], duration: number, token: string, add?: boolean) {
  const style = getComputedStyle(el);
  const word = (name: string) => style.getPropertyValue(name).trim();
  const easing = word(token) || word("--ease") || "ease-out";
  const timing: KeyframeAnimationOptions = { duration, easing, composite: add ? "add" : "replace" };
  try {
    return el.animate(frames, timing);
  } catch {
    // an engine that does not know linear() yet
    return el.animate(frames, { ...timing, easing: "ease-out" });
  }
}

/**
 * Watches the chips (the direct children of list) of the field box and moves them. fold is called first after
 * every change of the chips or of what is in them (a name that came later); it answers true when it changes the
 * chips again (too many lines): nothing moves until then. width gets the inner width of the box when it changes.
 * Returns the end of the watch.
 */
export function watchChips(
  box: HTMLElement,
  list: HTMLElement,
  ghosts: HTMLElement,
  { fold, width }: { fold: () => boolean; width: (px: number) => void },
): () => void {
  const places = () => {
    const at = new Map<HTMLElement, Place>();
    for (const el of Array.from(list.children) as HTMLElement[])
      at.set(el, { left: el.offsetLeft, top: el.offsetTop });
    return at;
  };
  const tall = () => Number.parseFloat(getComputedStyle(box).height) || 0;
  let was = places();
  let height = tall();
  let growing: Animation | null = null;
  // the chips a field opens with are just there
  let opened = false;
  const frame = requestAnimationFrame(() => {
    opened = true;
  });

  const enter = (el: HTMLElement, how: "move" | "fade") => {
    play(el, [{ opacity: 0 }, { opacity: 1 }], how === "fade" ? 120 : 100, "--ease");
    if (how === "move") play(el, [{ scale: "0.96" }, { scale: "1" }], 320, "--sp-pop");
  };
  const leave = (el: HTMLElement, at: Place, how: "move" | "fade") => {
    const ghost = el.cloneNode(true) as HTMLElement;
    for (const x of [ghost, ...ghost.querySelectorAll("[id]")]) x.removeAttribute("id");
    ghost.style.position = "absolute";
    ghost.style.left = `${at.left}px`;
    ghost.style.top = `${at.top}px`;
    ghosts.append(ghost);
    const end = how === "move" ? { opacity: 0, scale: "0.96" } : { opacity: 0 };
    const start = how === "move" ? { opacity: 1, scale: "1" } : { opacity: 1 };
    const gone = play(ghost, [start, end], how === "fade" ? 120 : 100, "--mv-out");
    gone.onfinish = () => ghost.remove();
    gone.oncancel = () => ghost.remove();
  };
  const grow = (from: number, to: number) => {
    if (Math.abs(from - to) < 1) return;
    const run = play(
      box,
      [
        { height: `${from}px`, overflow: "clip" },
        { height: `${to}px`, overflow: "clip" },
      ],
      to > from ? 300 : 200,
      to > from ? "--sp-size" : "--mv-out",
    );
    growing = run;
    run.onfinish = () => {
      if (growing === run) growing = null;
    };
  };

  const settle = () => {
    if (fold()) return;
    // a field that is still growing goes on from the height the eye sees
    const from = growing ? tall() : height;
    growing?.cancel();
    growing = null;
    const before = was;
    was = places();
    height = tall();
    const how = motion();
    if (!opened || how === "still" || document.hidden || typeof box.animate !== "function") return;
    for (const [el, at] of before) if (!was.has(el)) leave(el, at, how);
    for (const [el, at] of was) {
      const old = before.get(el);
      if (!old) enter(el, how);
      else if (how === "move" && (old.left !== at.left || old.top !== at.top))
        play(
          el,
          [{ translate: `${old.left - at.left}px ${old.top - at.top}px` }, { translate: "0px 0px" }],
          300,
          "--sp-size",
          true,
        );
    }
    if (how === "move") grow(from, height);
  };

  const chips = new MutationObserver(settle);
  chips.observe(list, { childList: true, characterData: true, subtree: true });
  // a window of another width moves the chips by itself
  let wide = 0;
  const size = new ResizeObserver(() => {
    if (!growing) {
      was = places();
      height = tall();
    }
    if (box.clientWidth === wide) return;
    wide = box.clientWidth;
    width(wide);
  });
  size.observe(box);
  return () => {
    cancelAnimationFrame(frame);
    chips.disconnect();
    size.disconnect();
    growing?.cancel();
    ghosts.replaceChildren();
  };
}
