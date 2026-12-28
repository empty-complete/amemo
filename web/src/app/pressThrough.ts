// While one theme fades over to another, two pictures lie over the page, and a press falls into <html>. It ends the
// fade and goes on to what lies under the pictures, every event of it in its turn: React Aria counts no press that
// began elsewhere, and a window takes one in <html> for a press outside of it and closes.
const REST = ["pointermove", "pointerup", "pointercancel", "mousedown", "mouseup", "click"] as const;
const FOCUSED = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

const under = (e: MouseEvent) => document.elementFromPoint(e.clientX, e.clientY);

/** What holds both ends of the press: the browser gives a click to it as well. */
function shared(begun: Element, end: Element | null): Element | null {
  let to: Element | null = begun;
  while (to && !to.contains(end)) to = to.parentElement;
  return to;
}

/** The same event, as if it had come to the element by itself. */
function give(e: MouseEvent, to: Element) {
  e.stopImmediatePropagation();
  const Copy = e.constructor as new (type: string, like: MouseEventInit) => MouseEvent;
  if (!to.dispatchEvent(new Copy(e.type, e))) return e.preventDefault();
  if (e.type !== "mousedown") return;
  // the browser would move the focus for its own event only
  const field = to.closest<HTMLElement>(FOCUSED);
  if (!field) return;
  e.preventDefault();
  field.focus({ preventScroll: true });
}

export function pressThrough(fade: ViewTransition) {
  const root = document.documentElement;
  const press = (down: PointerEvent) => {
    fade.skipTransition();
    const begun = under(down);
    if (down.target !== root || !begun || begun === root) return;
    const pass = (e: MouseEvent) => {
      if (e.type === "click") stop();
      if (e.target !== root) return;
      // a cancelled press has no place
      const to = e.type === "pointercancel" ? begun : shared(begun, under(e));
      if (to && to !== root) give(e, to);
    };
    const stop = () => {
      for (const kind of REST) window.removeEventListener(kind, pass, true);
    };
    for (const kind of REST) window.addEventListener(kind, pass, true);
    give(down, begun);
    // a press without a click, as a scroll by a finger, ends with the next one
    window.addEventListener("pointerdown", stop, { capture: true, once: true });
  };
  window.addEventListener("pointerdown", press, { capture: true, once: true });
  const end = () => window.removeEventListener("pointerdown", press, true);
  fade.finished.then(end, end);
}
