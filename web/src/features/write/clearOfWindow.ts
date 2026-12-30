// Where the messages stand while a window is open: never on its buttons. Under the window when there is room, else over
// it, and over the foot of one that fills the page. The sizes are those of the layout: a window may still be moving in.
import { type RefObject, useLayoutEffect } from "react";

const GAP = 8;

export function useClearOfWindow(stack: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const lines = stack.current;
    if (!lines) return;
    const windows = () => [...document.querySelectorAll<HTMLElement>(".modal-overlay:not([inert]) > .modal")];
    const place = () => {
      lines.style.bottom = "";
      const top = windows().at(-1);
      const high = lines.offsetHeight;
      if (!top || !high) return;
      const page = window.innerHeight;
      // both from the lower edge of the page
      const over = page - top.offsetTop;
      const under = over - top.offsetHeight;
      if (Number.parseFloat(getComputedStyle(lines).bottom) + high <= under) return;
      const foot = top.querySelector<HTMLElement>(".modal__foot")?.offsetHeight ?? 0;
      lines.style.bottom = `${(over + high + 2 * GAP <= page ? over : under + foot) + GAP}px`;
    };
    const sizes = new ResizeObserver(place);
    const look = () => {
      sizes.disconnect();
      for (const el of [document.documentElement, lines, ...windows()]) sizes.observe(el);
      place();
    };
    // a window is a child of the page itself
    const opened = new MutationObserver(look);
    opened.observe(document.body, { childList: true });
    look();
    return () => {
      opened.disconnect();
      sizes.disconnect();
    };
  }, [stack]);
}
