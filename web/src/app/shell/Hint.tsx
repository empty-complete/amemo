// The short name of the thing under the pointer or with the focus of the keyboard, for the whole app at once: the
// element says it in data-tip. An empty data-tip is a name that stands there already: it is told only when it is cut.
// The words are drawn for the eye; a reader has the name of the element itself.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const WAIT_MS = 400;
/** How far the hint stands from its thing and from the edge of the window. */
const GAP = 8;

type Citation = { row: Element; link: HTMLElement };
type Tip = {
  text: string;
  box: DOMRect;
  right: number | null;
  whole: boolean;
  above: boolean;
  citation: Citation | null;
};

const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1;

function textOf(host: HTMLElement) {
  if (host.dataset.tip) return host.dataset.tip;
  const name = host.querySelector<HTMLElement>("[data-name]") ?? host;
  if (host.dataset.whole && name !== host && getComputedStyle(name).display === "none")
    return host.dataset.whole;
  if (!cut(name) && ![...name.querySelectorAll<HTMLElement>("[data-part]")].some(cut)) return "";
  return host.dataset.whole || (name instanceof HTMLInputElement ? name.value : (name.textContent ?? ""));
}

// Keep both alternatives, the refusal and the actions clear, even when the question reflows.
function placeCitation(el: HTMLElement, { row, link }: Citation, hide: () => void) {
  // A notice or a moving row above can shift the link without resizing any of these boxes.
  let frame = 0;
  const place = () => {
    if (!link.isConnected || !row.contains(link)) return hide();
    const box = link.getBoundingClientRect();
    const hidden = box.bottom <= 0 || box.top >= window.innerHeight;
    if (el.hidden !== hidden) el.hidden = hidden;
    const { top, bottom } = row.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = el;
    const left = box.left + (box.width - width) / 2;
    const below = window.innerHeight - bottom;
    const above = below < height + 2 * GAP && top > below;
    const x = `${Math.max(GAP, Math.min(left, window.innerWidth - width - GAP))}px`;
    const y = `${above ? top - height - GAP : bottom + GAP}px`;
    if (el.style.left !== x) el.style.left = x;
    if (el.style.top !== y) el.style.top = y;
    frame = requestAnimationFrame(place);
  };
  place();
  return () => cancelAnimationFrame(frame);
}

export function Hints() {
  const [tip, setTip] = useState<Tip | null>(null);
  const plate = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let at: HTMLElement | null = null;
    let fromFocus = false;
    // the last deed was a press: a focus that comes with it is no question
    let hand = false;
    let touched = false;
    const off = () => {
      clearTimeout(timer);
      setTip(null);
    };
    const rest = (target: EventTarget | null, keyboard = false) => {
      const el = target instanceof Element ? target : null;
      // The row, option or chip takes focus on behalf of the name inside it.
      const direct = el?.closest<HTMLElement>("[data-tip]");
      const selector = "a, button, [role=option], [role=row], [data-question]";
      const row = keyboard && !direct && el?.matches(selector) ? el : null;
      const host = direct ?? row?.querySelector<HTMLElement>("[data-tip]") ?? null;
      if (host === at) return;
      off();
      at = host;
      fromFocus = keyboard;
      if (!host) return;
      const delay = host.closest(".news-page, .news-record") ? (keyboard ? 0 : 500) : WAIT_MS;
      timer = setTimeout(() => {
        if (!host.isConnected) return;
        // A short title can stand next to a cut subject or kind on the same link.
        const clipped = row?.querySelectorAll<HTMLElement>('[data-tip=""]');
        const anchor = (clipped && [...clipped].find((item) => textOf(item))) || host;
        const text = textOf(anchor);
        // in the column the names go down one under another: the hint stands beside it, not over the next name
        const right = host.closest("#sidebar")?.getBoundingClientRect().right ?? null;
        const version = anchor.closest(".vs .vs__row");
        const pair = anchor.matches(".news-cite") && anchor.closest(".need[data-cited]");
        if (text)
          setTip({
            text,
            box: (version ?? anchor).getBoundingClientRect(),
            right,
            whole: !!host.closest(".news-page, .news-record"),
            above: !!version || host.classList.contains("need-title"),
            citation: pair ? { row: pair, link: anchor } : null,
          });
      }, delay);
    };
    // Focus restoration can scroll the sheet under a stationary pointer. The hint follows its row.
    const reading = () => fromFocus && at?.matches(".need[data-cited] .news-cite:focus");
    const over = (e: PointerEvent) => {
      if (!reading()) rest(touched || e.pointerType === "touch" ? null : e.target);
    };
    const scroll = () => !reading() && off();
    // Scrolling can send pointerover without moving the mouse. A real move can choose a
    // different hint even while the citation keeps keyboard focus.
    let pointer: { x: number; y: number } | undefined;
    const move = (e: PointerEvent) => {
      if (e.buttons || e.pointerType === "touch" || (touched && e.pointerType !== "mouse")) return;
      if (!touched && pointer?.x === e.clientX && pointer.y === e.clientY) return;
      pointer = { x: e.clientX, y: e.clientY };
      if (!touched && !reading()) return;
      touched = false;
      rest(e.target);
    };
    const focus = (e: FocusEvent) => !hand && rest(e.target, true);
    const down = (e: PointerEvent) => {
      hand = true;
      touched = e.pointerType === "touch";
      if (touched) at = null;
      fromFocus = false;
      off();
    };
    const key = () => {
      hand = false;
      touched = false;
      at = null;
      off();
    };
    const leave = () => rest(null);
    const blur = () => fromFocus && leave();
    document.addEventListener("pointerover", over);
    document.addEventListener("pointermove", move);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("scroll", scroll, true);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", off);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("scroll", scroll, true);
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", off);
    };
  }, []);
  useLayoutEffect(() => {
    const el = plate.current;
    if (!el || !tip) return;
    if (tip.citation) return placeCitation(el, tip.citation, () => setTip(null));
    const { width, height } = el.getBoundingClientRect();
    const { box, right } = tip;
    const left = right === null ? box.left + (box.width - width) / 2 : right + GAP;
    const top =
      tip.above && box.top > height + GAP
        ? box.top - height - GAP
        : right === null
          ? box.bottom + GAP - 2
          : box.top + (box.height - height) / 2;
    el.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - width - GAP))}px`;
    el.style.top = `${Math.max(GAP, Math.min(top, window.innerHeight - height - GAP))}px`;
  }, [tip]);
  if (!tip) return null;
  return (
    <div
      ref={plate}
      className="icontip frametip"
      data-whole={tip.whole || undefined}
      data-cited={!!tip.citation || undefined}
      aria-hidden="true"
    >
      {tip.text}
    </div>
  );
}
