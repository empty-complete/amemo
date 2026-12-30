// A table, a formula or a block of code wider than its column scrolls in its own box. Such a box takes the focus, so the
// arrow keys scroll it too; one that fits is no stop on the way of Tab.
const BOXES = ".prose__table, .katex-display, pre";

function mark(text: HTMLElement) {
  for (const box of text.querySelectorAll<HTMLElement>(BOXES)) {
    if (box.scrollWidth > box.clientWidth) box.tabIndex = 0;
    else box.removeAttribute("tabindex");
  }
}

/** Watch the drawn text while it is on the page: its width changes with the window, the width of a formula when its
 * fonts come. Returns the end of it. */
export function reachWide(text: HTMLElement) {
  const again = () => mark(text);
  const seen = new ResizeObserver(again);
  seen.observe(text);
  // no fonts in the page of a test
  const fonts: FontFaceSet | undefined = document.fonts;
  fonts?.addEventListener("loadingdone", again);
  mark(text);
  return () => {
    seen.disconnect();
    fonts?.removeEventListener("loadingdone", again);
  };
}
