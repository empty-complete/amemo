// A long press of a finger opens the menu of a row, as the right button does. Android says it with contextmenu; an
// iPhone says nothing, so there a clock makes the same event.
const HOLD_MS = 500;
/** A finger that went so far scrolls. */
const MOVED = 10;

export function watchHolds(box: HTMLElement): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let from: PointerEvent | null = null;
  let held = false;
  const stop = () => {
    clearTimeout(timer);
    from = null;
  };
  const down = (e: PointerEvent) => {
    stop();
    held = false;
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    from = e;
    timer = setTimeout(() => {
      const { clientX, clientY, pointerType } = e;
      const asked = { bubbles: true, cancelable: true, clientX, clientY, pointerType };
      e.target?.dispatchEvent(new PointerEvent("contextmenu", asked));
      // a row that opens its menu by the press of its own button has done it by now
      held = true;
      stop();
    }, HOLD_MS);
  };
  const move = (e: PointerEvent) => {
    if (from && Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > MOVED) stop();
  };
  // the lifted finger presses the row: the press belonged to the menu
  const click = (e: MouseEvent) => {
    if (!held) return;
    held = false;
    e.preventDefault();
    e.stopPropagation();
  };
  box.addEventListener("pointerdown", down);
  box.addEventListener("pointermove", move);
  box.addEventListener("click", click, true);
  for (const kind of ["pointerup", "pointercancel", "contextmenu"]) box.addEventListener(kind, stop);
  return () => {
    stop();
    box.removeEventListener("pointerdown", down);
    box.removeEventListener("pointermove", move);
    box.removeEventListener("click", click, true);
    for (const kind of ["pointerup", "pointercancel", "contextmenu"]) box.removeEventListener(kind, stop);
  };
}
