// A table, a formula or a block of code wider than its column scrolls in its own box. Such a box takes the focus, so the
// arrow keys scroll it too; one that fits is no stop on the way of Tab.
const BOXES = ".prose__table, .katex-display, pre";

function mark(text: HTMLElement) {
  for (const box of text.querySelectorAll<HTMLElement>(BOXES)) {
    if (box.scrollWidth > box.clientWidth) box.tabIndex = 0;
    else box.removeAttribute("tabindex");
  }
}

/** Watch the drawn text while it is on the page: its width changes with the window. Returns the end of it. */
export function reachWide(text: HTMLElement) {
  const seen = new ResizeObserver(() => mark(text));
  seen.observe(text);
  mark(text);
  return () => seen.disconnect();
}
