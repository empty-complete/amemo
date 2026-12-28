// The text gives its room to the place beside it, and takes it back (FINAL 13). The layout changes once and no line
// breaks anew: the column slides from where it was seen, the place comes from the right and goes at once.
import { useLayoutEffect, useRef } from "react";
import { comeFrom, slideFrom } from "../../ui/motion/slide";

const PARTS = ".rec__row, .rec__col";
const MS = 250;
type Stood = { of?: string; open: boolean; lefts: number[] };

const partsOf = (rec: HTMLElement) => [...rec.querySelectorAll<HTMLElement>(PARTS)];

/** The page as it is still seen while its next face is rendered: a text and its versions are two faces of one. */
function standing(): Stood | null {
  const rec = document.querySelector<HTMLElement>(".rec");
  if (!rec) return null;
  const lefts = partsOf(rec).map((el) => el.getBoundingClientRect().left);
  return { of: rec.dataset.of, open: rec.dataset.beside !== undefined, lefts };
}

/** Ends the slide that runs now: every part is at its place. */
let settle = () => {};

function move(rec: HTMLElement, lefts: number[], open: boolean) {
  settle();
  const runs = partsOf(rec).map((el, i) => {
    const before = lefts[i];
    return before === undefined ? null : slideFrom(el, before, MS, "--sp-size");
  });
  const aside = rec.querySelector<HTMLElement>(":scope > .beside");
  if (open && aside) comeFrom(aside, 14, MS);
  const page = rec.querySelector<HTMLElement>(":scope > .rec__page");
  const run = runs.find((x) => x);
  if (!page || !run) return;
  // the column still stands past the right edge of its pane: no bar to scroll it comes for that
  page.style.overflowX = "hidden";
  settle = () => {
    settle = () => {};
    for (const x of runs) x?.cancel();
    page.style.overflowX = "";
  };
  const end = settle;
  run.onfinish = () => end === settle && end();
}

/** of: the record; open: something stands beside its text. The first drawing of a record has no motion. */
export function useGiveRoom(of: string | undefined, open: boolean) {
  const rec = useRef<HTMLDivElement>(null);
  const drawn = useRef<boolean>(undefined);
  const before = useRef<Stood | null>(null);
  if (drawn.current !== open) before.current = standing();
  useLayoutEffect(() => {
    drawn.current = open;
    const was = before.current;
    before.current = null;
    if (!was || was.of !== of || was.open === open) return;
    // the left column of the program may fold for it in this very step: the layout is the last one only then
    queueMicrotask(() => rec.current && move(rec.current, was.lefts, open));
  }, [of, open]);
  return rec;
}
