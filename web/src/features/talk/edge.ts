// The moves of a card: it comes from a little below, when it becomes shorter or longer only its lower edge goes, and
// put away it goes up to the line in its place.
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { motion, play } from "../../ui/motion/chips";
import { fadeIn, riseIn, travels } from "../../ui/motion/slide";
import { takeFresh } from "./cards";
import { coarse, useTools } from "./tools";

/** The words of a card come a moment after it. */
const SETTLES = 1200;
/** How long its lower edge goes. */
const GROWS = 300;

const able = (el: HTMLElement | null): el is HTMLElement => typeof el?.animate === "function";

const edge = (px: number) => ({ height: `${px}px`, overflow: "clip" });

/** A card that comes into the list just now is brought into view whole. After a press on an answer the cursor stands
 * on its round arrow. The time of that press comes back. */
export function useArrival(
  id: string,
  box: RefObject<HTMLElement | null>,
  yes?: RefObject<HTMLElement | null>,
): RefObject<number> {
  const born = useRef(0);
  const { reveal } = useTools();
  const show = useRef(reveal);
  show.current = reveal;
  useLayoutEffect(() => {
    const el = box.current;
    const came = takeFresh(id);
    if (!el || !came) return;
    if (came.pressed) {
      born.current = Date.now();
      if (!coarse()) yes?.current?.focus({ preventScroll: true });
    }
    riseIn(el, 8, 220);
    show.current(el);
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => show.current(el));
    watch.observe(el);
    const end = setTimeout(() => watch.disconnect(), SETTLES);
    return () => {
      clearTimeout(end);
      watch.disconnect();
    };
  }, [id, box, yes]);
  return born;
}

/** What went wrong is said at the foot of a card, over its buttons: once the card has grown for these words, it is
 * brought into view whole. One that came with them stays where it is. */
export function useSaid(box: RefObject<HTMLElement | null>, words: string) {
  const { reveal } = useTools();
  const show = useRef(reveal);
  show.current = reveal;
  const said = useRef(words);
  useEffect(() => {
    if (said.current === words) return;
    said.current = words;
    if (!words) return;
    const grown = setTimeout(() => box.current && show.current(box.current), GROWS + 20);
    return () => clearTimeout(grown);
  }, [box, words]);
}

/** The foot of a card that has become its result shows anew: the rest stands where it stood. */
export function useAnew(foot: RefObject<HTMLElement | null>, state: string) {
  const was = useRef(state);
  useLayoutEffect(() => {
    if (was.current === state) return;
    was.current = state;
    fadeIn(foot.current);
  }, [foot, state]);
}

/** Tells how high a card was at the moment it goes. */
export function useTall(box: RefObject<HTMLElement | null>, tall: RefObject<number>) {
  useLayoutEffect(() => {
    const el = box.current;
    return () => {
      tall.current = el?.offsetHeight ?? 0;
    };
  }, [box, tall]);
}

/** The line in the place of a card that high: it shows, and what stood under the card goes up to it. */
export function shut(el: HTMLElement | null, tall: number) {
  if (!el || !tall) return;
  fadeIn(el);
  if (travels() && tall > el.offsetHeight) play(el, [edge(tall), edge(el.offsetHeight)], 200, "--mv-out");
}

/** look: what the card shows; the edge goes from where it stood when this becomes another one. */
export function useEdge(ref: RefObject<HTMLElement | null>, look: string) {
  const height = useRef(0);
  const running = useRef<Animation | null>(null);
  const shown = useRef(look);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const was = height.current;
    height.current = el.offsetHeight;
    if (shown.current === look) return;
    shown.current = look;
    if (!was || Math.abs(was - height.current) < 1 || motion() !== "move" || !able(el)) return;
    running.current = play(el, [edge(was), edge(height.current)], GROWS, "--sp-size");
  }, [ref, look]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // what is typed moves the edge without a path: it is only remembered where it stands
    const watch = new ResizeObserver(() => {
      if (running.current?.playState !== "running") height.current = el.offsetHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
}
