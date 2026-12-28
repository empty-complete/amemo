// The short name of the thing under the pointer or with the focus of the keyboard, for the whole frame at once: the
// element says it in data-tip. An empty data-tip is a name that stands there already: it is told only when it is cut.
// The words are drawn for the eye; a reader has the name of the element itself.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const WAIT_MS = 400;
/** How far the hint stands from its thing and from the edge of the window. */
const GAP = 8;

type Tip = { text: string; box: DOMRect; right: number | null };

function textOf(host: HTMLElement) {
  if (host.dataset.tip) return host.dataset.tip;
  const name = host.querySelector<HTMLElement>("[data-name]") ?? host;
  return name.scrollWidth > name.clientWidth ? (name.textContent ?? "") : "";
}

export function Hints() {
  const [tip, setTip] = useState<Tip | null>(null);
  const plate = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let at: HTMLElement | null = null;
    // the last deed was a press: a focus that comes with it is no question
    let hand = false;
    const off = () => {
      clearTimeout(timer);
      setTip(null);
    };
    const rest = (target: EventTarget | null) => {
      const host = target instanceof Element ? target.closest<HTMLElement>("[data-tip]") : null;
      if (host === at) return;
      off();
      at = host;
      if (!host) return;
      timer = setTimeout(() => {
        const text = host.isConnected ? textOf(host) : "";
        // in the column the names go down one under another: the hint stands beside it, not over the next name
        const right = host.closest("#sidebar")?.getBoundingClientRect().right ?? null;
        if (text) setTip({ text, box: host.getBoundingClientRect(), right });
      }, WAIT_MS);
    };
    const over = (e: PointerEvent) => e.pointerType !== "touch" && rest(e.target);
    const focus = (e: FocusEvent) => !hand && rest(e.target);
    const down = () => {
      hand = true;
      off();
    };
    const key = () => {
      hand = false;
      at = null;
      off();
    };
    const leave = () => rest(null);
    document.addEventListener("pointerover", over);
    document.addEventListener("focusin", focus);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("scroll", off, true);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", off);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("scroll", off, true);
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", off);
    };
  }, []);
  useLayoutEffect(() => {
    const el = plate.current;
    if (!el || !tip) return;
    const { width, height } = el.getBoundingClientRect();
    const { box, right } = tip;
    const left = right === null ? box.left + (box.width - width) / 2 : right + GAP;
    const top = right === null ? box.bottom + GAP - 2 : box.top + (box.height - height) / 2;
    el.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - width - GAP))}px`;
    el.style.top = `${Math.max(GAP, Math.min(top, window.innerHeight - height - GAP))}px`;
  }, [tip]);
  if (!tip) return null;
  return (
    <div ref={plate} className="icontip frametip" aria-hidden="true">
      {tip.text}
    </div>
  );
}
