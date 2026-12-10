// A panel over the map stage that opens under its button in the map header: its right edge lines up with the
// button's right edge and its top sits just under the button. Where the stage is too narrow for that (a phone),
// the panel spans the stage between the side margins, still under the button.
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
      const top = Math.round(b.bottom - s.top + GAP);
      const room = b.right - s.left - MARGIN;
      const maxHeight = `${Math.max(120, Math.round(s.bottom - s.top - top - MARGIN))}px`;
      setStyle(
        room >= minWidth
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
