// Recognised tokens highlighted inside the capture field: a mirror layer behind the transparent textarea draws
// only the marks (its text is transparent) with the field's own font, padding and wrapping, so the textarea stays a
// plain native field for typing, selection, spelling and screen readers.
import { type RefObject, useLayoutEffect, useRef } from "react";

export type MarkState = "tag" | "mention" | "link" | "missing" | "pending";
export interface Mark {
  start: number;
  end: number;
  state: MarkState;
}

const COPIED = [
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "font-feature-settings",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-indent",
  "text-transform",
  "tab-size",
  "direction",
  "box-sizing",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
] as const;

export function CaptureHighlight({
  text,
  marks,
  field,
}: {
  text: string;
  marks: readonly Mark[];
  field: RefObject<HTMLTextAreaElement | null>;
}) {
  const mirror = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = field.current;
    const box = mirror.current;
    if (!area || !box) return;
    const sync = () => {
      const style = getComputedStyle(area);
      for (const name of COPIED) box.style.setProperty(name, style.getPropertyValue(name));
      box.scrollTop = area.scrollTop;
    };
    sync();
    const onScroll = () => {
      box.scrollTop = area.scrollTop;
    };
    area.addEventListener("scroll", onScroll);
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resize?.observe(area);
    return () => {
      area.removeEventListener("scroll", onScroll);
      resize?.disconnect();
    };
  }, [field]);
  // typing can scroll the field; the marks follow it
  useLayoutEffect(() => {
    if (mirror.current && field.current) mirror.current.scrollTop = field.current.scrollTop;
  });

  const parts = [];
  let at = 0;
  for (const m of marks) {
    if (m.start < at) continue;
    if (m.start > at) parts.push(text.slice(at, m.start));
    parts.push(
      <mark key={m.start} className="quick__mark" data-state={m.state}>
        {text.slice(m.start, m.end)}
      </mark>,
    );
    at = m.end;
  }
  parts.push(text.slice(at));
  return (
    <div ref={mirror} className="quick__mirror" aria-hidden="true">
      {parts}
      {/* a final line break still takes a line, as in the textarea */}
      {"​"}
    </div>
  );
}
