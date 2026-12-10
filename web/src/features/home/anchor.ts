// A panel over the map stage that opens under its button in the map header: its right edge lines up with the
// button's right edge and its top sits just under the button. Where the stage is too narrow for that (a phone),
// the panel spans the stage between the side margins, under the whole header.
import { type CSSProperties, type RefObject, useLayoutEffect, useState } from "react";

const GAP = 6;
const MARGIN = 16;

export function useAnchoredPanel(
  open: boolean,
  button: RefObject<HTMLElement | null>,
  stage: RefObject<HTMLElement | null>,
  minWidth: number,
): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const b = button.current?.getBoundingClientRect();
      const s = stage.current?.getBoundingClientRect();
      if (!b || !s) return;
      const room = b.right - s.left - MARGIN;
      const wide = room >= minWidth;
      // the panel never covers another header control: it starts under the lowest one it spans horizontally
      const left = wide ? Math.max(s.left + MARGIN, b.right - Math.min(room, minWidth)) : s.left + MARGIN;
      const right = wide ? b.right : s.right - MARGIN;
      const head = button.current?.closest(".home__head");
      const below = [...(head?.querySelectorAll<HTMLElement>("button, [role=radiogroup]") ?? [])]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width && r.right > left && r.left < right)
        .reduce((low, r) => Math.max(low, r.bottom), b.bottom);
      const top = Math.round(below - s.top + GAP);
      const maxHeight = `${Math.max(120, Math.round(s.bottom - s.top - top - MARGIN))}px`;
      setStyle(
        wide
          ? { top, right: Math.round(s.right - b.right), left: "auto", maxWidth: room, maxHeight }
          : { top, right: MARGIN, left: MARGIN, width: "auto", maxWidth: "none", maxHeight },
      );
    };
    place();
    window.addEventListener("resize", place);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (button.current) ro?.observe(button.current);
    if (stage.current) ro?.observe(stage.current);
    return () => {
      window.removeEventListener("resize", place);
      ro?.disconnect();
    };
  }, [open, button, stage, minWidth]);
  return open ? style : undefined;
}
