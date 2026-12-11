// The capture field grows with its text, from `min` to `max` lines, then scrolls inside. The height is measured on a
// hidden twin of the field (same width, font, padding), so the field itself never collapses to measure: no jump of
// the caret or of the elements around it. The height change itself is a short CSS transition (write.css).
import { type RefObject, useLayoutEffect } from "react";

const COPIED = [
  "box-sizing",
  "width",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "letter-spacing",
  "line-height",
  "text-transform",
  "word-spacing",
  "tab-size",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "scrollbar-gutter",
  "scrollbar-width",
] as const;

let twin: HTMLTextAreaElement | null = null;

function measure(area: HTMLTextAreaElement, min: number, max: number) {
  if (!twin) {
    twin = document.createElement("textarea");
    twin.setAttribute("aria-hidden", "true");
    twin.tabIndex = -1;
    Object.assign(twin.style, {
      position: "absolute",
      top: "0",
      left: "-9999px",
      visibility: "hidden",
      overflow: "hidden",
      height: "0",
      minHeight: "0",
      maxHeight: "none",
      resize: "none",
      pointerEvents: "none",
    });
  }
  if (!twin.isConnected) document.body.append(twin);
  const cs = getComputedStyle(area);
  for (const name of COPIED) twin.style.setProperty(name, cs.getPropertyValue(name));
  twin.style.width = `${area.getBoundingClientRect().width}px`;
  const line = Number.parseFloat(cs.lineHeight) || Number.parseFloat(cs.fontSize) * 1.5;
  const edges =
    Number.parseFloat(cs.paddingTop) +
    Number.parseFloat(cs.paddingBottom) +
    (cs.boxSizing === "border-box"
      ? Number.parseFloat(cs.borderTopWidth) + Number.parseFloat(cs.borderBottomWidth)
      : 0);
  twin.value = area.value || area.placeholder || "";
  const content = twin.scrollHeight - Number.parseFloat(cs.paddingTop) - Number.parseFloat(cs.paddingBottom);
  const lines = Math.max(min, Math.min(max, Math.round(content / line)));
  return { height: Math.ceil(lines * line + edges), overflow: content / line > max + 0.01 };
}

export function useAutoGrow(
  ref: RefObject<HTMLTextAreaElement | null>,
  text: string | undefined,
  min = 1,
  max = 12,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text is read from the field; a new text re-measures
  useLayoutEffect(() => {
    const area = ref.current;
    if (!area) return;
    const apply = () => {
      if (!area.isConnected || !area.getClientRects().length) return;
      const { height, overflow } = measure(area, min, max);
      area.style.height = `${height}px`;
      area.style.overflowY = overflow ? "auto" : "hidden";
    };
    apply();
    if (typeof ResizeObserver === "undefined") return;
    let width = area.getBoundingClientRect().width;
    const ro = new ResizeObserver(() => {
      const w = area.getBoundingClientRect().width;
      if (Math.abs(w - width) < 0.5) return;
      width = w;
      apply();
    });
    ro.observe(area);
    return () => ro.disconnect();
  }, [ref, text, min, max]);
}
