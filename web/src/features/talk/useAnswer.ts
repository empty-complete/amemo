// The words of an answer after they are drawn: a new piece fades in and only the lower edge goes down; a long older
// answer is cut after its twelfth line.
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { motion, play } from "../../ui/motion/chips";
import { cutAt } from "./rows";

const LONG = 16;
const SHOWN = 12;
/** Room of the gaps between the paragraphs of twelve lines. */
const GAPS = 30;

/** The letters after the first `from` of them, each run in a box of its own. */
function newParts(root: HTMLElement, from: number): HTMLElement[] {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walk.nextNode()) texts.push(walk.currentNode as Text);
  const out: HTMLElement[] = [];
  let at = 0;
  for (const text of texts) {
    const end = at + text.data.length;
    if (end > from && text.data.trim()) {
      const part = at < from ? text.splitText(from - at) : text;
      const box = document.createElement("span");
      part.replaceWith(box);
      box.append(part);
      out.push(box);
    }
    at = end;
  }
  return out;
}

function foldAt(words: HTMLElement): number | null {
  const line = Number.parseFloat(getComputedStyle(words).lineHeight) || 22;
  if (words.offsetHeight <= LONG * line) return null;
  const range = document.createRange();
  range.selectNodeContents(words);
  const { top } = words.getBoundingClientRect();
  const lines = Array.from(range.getClientRects(), (rect) => rect.bottom - top);
  return cutAt(lines, SHOWN * line + GAPS);
}

/** read: the answer was opened, it is not cut again. */
export function useAnswer(
  box: RefObject<HTMLDivElement | null>,
  { grows, folds, read }: { grows: boolean; folds: boolean; read: () => void },
) {
  const [cut, setCut] = useState<number | null>(null);
  const open = () => {
    const el = box.current;
    if (cut === null || !el) return;
    read();
    flushSync(() => setCut(null));
    if (motion() !== "move" || typeof el.animate !== "function") return;
    play(
      el,
      [
        { height: `${cut}px`, overflow: "clip" },
        { height: `${el.offsetHeight}px`, overflow: "clip" },
      ],
      300,
      "--sp-size",
    );
  };
  const how = useRef({ grows, folds, cut, open });
  how.current = { grows, folds, cut, open };
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof MutationObserver === "undefined" || typeof ResizeObserver === "undefined") return;
    let height = el.offsetHeight;
    let letters = el.textContent?.length ?? 0;
    let width = el.clientWidth;
    let running: Animation | null = null;
    const words = () => el.firstElementChild as HTMLElement | null;
    const fold = () => {
      const text = words();
      const at = text && how.current.folds ? foldAt(text) : null;
      if (at !== how.current.cut) flushSync(() => setCut(at));
    };
    const drawn = () => {
      const from = running ? el.getBoundingClientRect().height : height;
      running?.cancel();
      running = null;
      const before = letters;
      letters = el.textContent?.length ?? 0;
      height = el.offsetHeight;
      fold();
      const level = motion();
      if (!how.current.grows || letters <= before || level === "still" || document.hidden) return;
      if (typeof el.animate !== "function") return;
      const bubble = el.closest<HTMLElement>(".tbub");
      if (before) {
        for (const part of newParts(el, before))
          play(part, [{ opacity: 0 }, { opacity: 1 }], level === "fade" ? 200 : 140, "--ease");
        // the boxes round the new words are no new words
        changes.takeRecords();
        if (level === "move" && height - from > 1)
          running = play(
            el,
            [
              { height: `${from}px`, overflow: "clip" },
              { height: `${height}px`, overflow: "clip" },
            ],
            300,
            "--sp-size",
          );
      } else if (bubble) {
        // the cloud becomes the bubble: its upper left corner stays
        const small = level === "move" ? { opacity: 0, scale: "0.86" } : { opacity: 0 };
        play(bubble, [small, { opacity: 1, scale: "1" }], level === "move" ? 300 : 200, "--sp-size");
      }
    };
    const changes = new MutationObserver(drawn);
    changes.observe(el, { childList: true, subtree: true });
    // other lines in another width: the cut never goes through one
    const size = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      if (how.current.cut !== null) fold();
    });
    size.observe(el);
    // a link under the cut has the focus: it has to be seen
    const reached = (e: FocusEvent) => {
      if (how.current.cut === null || !(e.target instanceof Element)) return;
      if (e.target.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom) how.current.open();
    };
    el.addEventListener("focusin", reached);
    return () => {
      el.removeEventListener("focusin", reached);
      changes.disconnect();
      size.disconnect();
      running?.cancel();
    };
  }, [box]);
  // read whole once, or the last one again: nothing is cut
  useEffect(() => {
    if (!folds) setCut(null);
  }, [folds]);

  return { cut, open };
}
