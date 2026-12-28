// The question goes to the middle and the answer grows down from there. A reader at the end follows the end.
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion } from "../../ui/motion/chips";
import { spotOf, type Theme } from "./rows";

const FADE = 16;
/** He alone under the bubbles is nothing to go down for. */
const FAR = 64;
/** The bubbles have to be so much higher than the view before a map helps. */
const MAPPED = 48;
/** The words of the records come a moment after their bubbles. */
const SETTLES = 1200;

const easeOut = (x: number) => 1 - (1 - x) ** 3;

type Parts = {
  log: RefObject<HTMLDivElement | null>;
  /** The bubbles, he and the questions under him. */
  list: RefObject<HTMLDivElement | null>;
  /** Stands after the last of them. */
  end: RefObject<HTMLDivElement | null>;
};

export type Scroll = {
  far: boolean;
  news: boolean;
  mapped: boolean;
  /** The theme one reads now. */
  now: number;
  toEnd: () => void;
  /** cursor: it goes along, to the question. */
  toTheme: (at: number, cursor: boolean) => void;
  /** Brings a card into view whole. */
  reveal: (el: HTMLElement) => void;
};

export function useScroll(
  { log, list, end }: Parts,
  themes: readonly Theme[],
  /** The question on its way from this window; a new one goes to the middle. */
  asked: { id: string; at: string } | undefined,
  /** Where the talk opens: at this question, else at its end. */
  opened: string | null,
): Scroll {
  const [look, setLook] = useState({ far: false, news: false, mapped: false, now: 0 });
  const run = useRef(0);
  /** The view at the question asked last: the list is so high that it can stay there. */
  const room = useRef<number | null>(null);
  const centered = useRef(false);
  const hold = useRef<{ at: string | null } | null>({ at: opened });
  const locked = useRef<number | null>(null);
  const marks = useRef(themes);
  marks.current = themes;

  const turn = useCallback(
    (id: string) => {
      const rows = list.current?.querySelectorAll<HTMLElement>("[data-turn]") ?? [];
      return [...rows].find((row) => row.dataset.turn === id) ?? null;
    },
    [list],
  );

  const see = useCallback(() => {
    const [box, stop] = [log.current, end.current];
    if (!box || !stop) return;
    const [view, top, bottom] = [box.clientHeight, box.scrollTop, stop.offsetTop];
    const rest = Math.min(bottom, box.scrollHeight) - top - view;
    box.style.setProperty("--up", `${Math.max(0, Math.min(FADE, top))}px`);
    box.style.setProperty("--low", `${Math.max(0, Math.min(FADE, rest))}px`);
    let now = locked.current;
    if (now === null) {
      // the line one reads at goes down to the field as the end comes near: the last theme has its turn too
      const line = top + MAPPED + Math.max(0, 1 - Math.max(0, rest) / (view || 1)) * (view - MAPPED);
      now = marks.current.findLastIndex((theme) => (turn(theme.id)?.offsetTop ?? 0) <= line);
    }
    const next = { far: rest > FAR, mapped: bottom > view + MAPPED, now: Math.max(0, now) };
    setLook((old) => {
      const news = old.news && next.far;
      const same =
        old.far === next.far && old.mapped === next.mapped && old.now === next.now && old.news === news;
      return same ? old : { ...next, news };
    });
  }, [log, end, turn]);

  const go = useCallback(
    (to: number, still = false) => {
      const box = log.current;
      if (!box) return;
      cancelAnimationFrame(run.current);
      const from = box.scrollTop;
      const way = Math.max(0, Math.min(to, box.scrollHeight - box.clientHeight)) - from;
      if (still || motion() !== "move" || Math.abs(way) > box.clientHeight || Math.abs(way) < 1) {
        box.scrollTop = from + way;
        see();
        return;
      }
      const start = performance.now();
      const step = (at: number) => {
        const part = Math.min(1, Math.max(0, (at - start) / 300));
        box.scrollTop = from + way * easeOut(part);
        if (part < 1) run.current = requestAnimationFrame(step);
      };
      run.current = requestAnimationFrame(step);
    },
    [log, see],
  );

  /** The question to its place in the view, with room under it for the answer. */
  const place = useCallback(
    (id: string, still?: boolean) => {
      const [box, all, el] = [log.current, list.current, turn(id)];
      if (!box || !all || !el) return;
      const question = el.querySelector<HTMLElement>("[data-mine]");
      const top = Math.max(0, el.offsetTop - spotOf(box.clientHeight, question?.offsetHeight ?? 0));
      // only the last one needs the room; an older one has its answer under it
      const last = !el.nextElementSibling;
      centered.current = true;
      room.current = last ? top : null;
      all.style.minHeight = last ? `${top + box.clientHeight}px` : "";
      go(top, still);
    },
    [log, list, turn, go],
  );

  const id = asked?.id;
  const at = asked?.at;
  const placed = useRef(at);
  useLayoutEffect(() => {
    if (!id || at === placed.current) return;
    placed.current = at;
    hold.current = null;
    locked.current = null;
    place(id);
  }, [id, at, place]);

  // a talk opens at its end, or at the question it was opened for, and stays there until it is drawn
  useLayoutEffect(() => {
    const box = log.current;
    const all = list.current;
    if (!box || !all || typeof ResizeObserver === "undefined") return;
    const settle = () => {
      const { current: held } = hold;
      if (held?.at && turn(held.at)) place(held.at, true);
      else if (held) box.scrollTop = box.scrollHeight;
    };
    settle();
    see();
    let was = {
      view: box.clientHeight,
      width: box.clientWidth,
      last: "",
      tall: 0,
      end: end.current?.offsetTop ?? 0,
    };
    const watch = new ResizeObserver(() => {
      settle();
      const row = all.querySelector<HTMLElement>("[data-turn]:last-of-type");
      const bottom = end.current?.offsetTop ?? 0;
      const now = {
        view: box.clientHeight,
        width: box.clientWidth,
        last: row?.dataset.turn ?? "",
        tall: bottom - (row?.offsetTop ?? 0),
        end: bottom,
      };
      const gap = was.end - box.scrollTop - was.view;
      if (now.view !== was.view && !hold.current) {
        if (room.current !== null) all.style.minHeight = `${room.current + now.view}px`;
        // the field has grown: the end that was in sight stays in sight
        if (gap <= FAR && now.view < was.view) box.scrollTop += was.view - now.view;
      }
      // The end mark is above the bottom padding. Keep it in sight through every frame of a growing card.
      if (!hold.current && !centered.current && locked.current === null && gap <= FAR) {
        if (now.width !== was.width) box.scrollTop = box.scrollHeight;
        else if (bottom > was.end) box.scrollTop = Math.max(box.scrollTop, bottom + FADE - now.view);
      }
      const came = now.last !== was.last || now.tall > was.tall + 1;
      const far = bottom - box.scrollTop - now.view > FAR;
      if (came && was.last && far && !hold.current)
        setLook((old) => (old.news ? old : { ...old, news: true }));
      was = now;
      see();
    });
    watch.observe(box);
    watch.observe(all);
    // The room reserved under a new question can hide a change of height from the outer observer.
    if (all.firstElementChild) watch.observe(all.firstElementChild);
    const free = () => {
      hold.current = null;
      centered.current = false;
      locked.current = null;
      cancelAnimationFrame(run.current);
    };
    const late = setTimeout(() => {
      hold.current = null;
    }, SETTLES);
    const inputs = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    for (const input of inputs) box.addEventListener(input, free, { passive: true });
    box.addEventListener("scroll", see, { passive: true });
    return () => {
      watch.disconnect();
      clearTimeout(late);
      cancelAnimationFrame(run.current);
      for (const input of inputs) box.removeEventListener(input, free);
      box.removeEventListener("scroll", see);
    };
  }, [log, list, end, turn, place, see]);

  // other themes: the map says at once which one is read
  useEffect(() => {
    if (themes.length) see();
  }, [themes, see]);

  return useMemo(
    () => ({
      ...look,
      toEnd: () => {
        hold.current = null;
        centered.current = false;
        locked.current = null;
        const [box, stop] = [log.current, end.current];
        if (box && stop) go(stop.offsetTop + FADE - box.clientHeight);
      },
      toTheme: (at, cursor) => {
        const row = turn(marks.current[at]?.id ?? "");
        if (!row) return;
        const day = row.previousElementSibling;
        // the day a theme begins with comes along
        const top =
          day instanceof HTMLElement && "day" in day.dataset ? day.offsetTop + 4 : row.offsetTop - 16;
        hold.current = null;
        locked.current = at;
        go(top);
        see();
        if (cursor) row.querySelector<HTMLElement>("[data-bubble]")?.focus({ preventScroll: true });
      },
      reveal: (el) => {
        const box = log.current;
        if (!box || hold.current) return;
        const over = el.offsetTop - 20;
        const bottom = el.offsetTop + el.offsetHeight;
        const last = end.current?.offsetTop ?? bottom;
        const under = (last >= bottom && last - bottom <= FAR ? last : bottom) + FADE - box.clientHeight;
        if (box.scrollTop > over || box.scrollTop < under) go(Math.min(over, under));
      },
    }),
    [look, log, end, turn, go, see],
  );
}
