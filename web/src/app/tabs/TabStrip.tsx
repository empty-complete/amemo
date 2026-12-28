// The strip of tabs in the head of the program. Every place in it is counted (widths.ts), nothing is measured but the
// names: a tab stands at its place at once and only slides there, so a second × is under the finger while the row moves.
// In a window that is not wide one button with the name of the page stands for the strip.
import { type KeyboardEvent, type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { motion, play } from "../../ui/motion/chips";
import { dragRegion } from "../shell/WindowControls";
import { useRem, useWidth } from "../shell/width";
import { shortcuts } from "../shortcuts";
import { closeTab, newTab } from "./deeds";
import { keepFocusHere } from "./memory";
import { useSaid } from "./said";
import { isHome, type Tab, tabs, useTabs } from "./store";
import { TabList } from "./TabList";
import { useTroubled } from "./troubled";
import { share, wanted } from "./widths";
import "./tabs.css";

/** px at the usual size of letters, as in widths.ts. */
const GAP = 4;
/** What the head holds beside the strip: up to its left edge; the buttons of the window; the empty place by which the
 * window is dragged; «+». */
const BESIDE = 260 + 146 + 96 + 36;
const LIST = 36;
/** A tab of which less is seen at the end of the strip is not drawn. */
const SLIVER = 32;
/** How far from the edge the open tab is brought in, past the melting end. */
const EDGE = 20;

const rem = (px: number) => `${px / 16}rem`;
const said = (...words: (string | false)[]) => words.filter(Boolean).join(". ") || undefined;
const unit = () => (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;

const measured = new Map<string, number>();
/** How wide a name is. The letters are those of the system, so each is measured once. */
function widthOf(name: string): number {
  const one = unit();
  const key = `${one} ${name}`;
  const known = measured.get(key);
  if (known !== undefined) return known;
  const probe = document.createElement("span");
  probe.className = "tabprobe";
  probe.textContent = name;
  document.body.append(probe);
  const width = Math.ceil(probe.getBoundingClientRect().width / one);
  probe.remove();
  // a title that is being typed is a new name with each letter
  if (measured.size > 500) measured.clear();
  measured.set(key, width);
  return width;
}

export function TabStrip() {
  const width = useWidth();
  const several = useTabs().tabs.length > 1;
  const heard = useSaid();
  return (
    <>
      {width === "wide" ? <Strip /> : (width === "mid" || several) && <OneTab slim={width === "slim"} />}
      <p className="sr-only" role="status">
        {heard}
      </p>
    </>
  );
}

/** Mark and name of a tab; three grey blocks while a page was never asked for its name. bad: its text needs the person,
 * and the round «!» stands for the mark of the page. */
function Name({ tab, bad }: { tab: Tab; bad: boolean }) {
  if (!tab.name)
    return (
      <span className="ftab__wait" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    );
  return (
    <>
      <Icon name={bad ? "alert" : (tab.mark ?? "file")} className={bad ? "ftab__bad" : undefined} />
      <span className="ftab__name" data-name>
        {tab.name}
      </span>
    </>
  );
}

function OneTab({ slim }: { slim: boolean }) {
  const { t } = useTranslation();
  const { tabs: all, front } = useTabs();
  const troubled = useTroubled();
  const tab = all.find((other) => other.id === front);
  const name = tab?.name ?? t("region.loading");
  const count = all.length;
  return (
    <div className="bar__tabs" {...dragRegion}>
      <TabList className="bar__one" label={count > 1 ? t("tabs.one_of", { name, n: count }) : name} tip="">
        {!slim && tab && <Name tab={tab} bad={troubled(tab)} />}
        {count > 1 && <small>{slim ? count : `· ${count}`}</small>}
        <Icon name="down" />
      </TabList>
    </div>
  );
}

function Strip() {
  const { t } = useTranslation();
  const { tabs: all, front } = useTabs();
  const troubled = useTroubled();
  const wide = useRem() * 16;
  const at = Math.max(
    0,
    all.findIndex((tab) => tab.id === front),
  );
  // after a press on × the next tab stands where the closed one stood, until the pointer leaves the strip
  const [held, setHeld] = useState<ReadonlyMap<string, number> | null>(null);
  const keeps = held && all.every((tab) => held.has(tab.id)) ? held : null;
  const gaps = GAP * (all.length - 1);
  const room = wide - BESIDE - gaps;
  const wants = all.map((tab, i) => wanted(tab.name ? widthOf(tab.name) : 0, i === at));
  const widths = keeps ? all.map((tab) => keeps.get(tab.id) ?? 0) : share(wants, at, room);
  const lefts = widths.map((_, i) => widths.slice(0, i).reduce((sum, width) => sum + width + GAP, 0));
  const total = widths.reduce((sum, width) => sum + width, gaps);
  const over = total > room + gaps;
  const seen = over ? room + gaps - LIST : total;
  const alone = all.length === 1 && all.every(isHome);

  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const open = { left: lefts[at] ?? 0, width: widths[at] ?? 0 };

  /** The ends melt where the row goes on. */
  function edges() {
    const el = box.current;
    if (!el) return;
    const one = unit();
    const from = el.scrollLeft / one;
    const to = from + el.clientWidth / one;
    el.toggleAttribute("data-l", from > 2);
    el.toggleAttribute("data-r", to < total - 2);
    for (const [i, tab] of [...(row.current?.querySelectorAll('[role="tab"]') ?? [])].entries()) {
      const left = lefts[i] ?? 0;
      const part = Math.min(to, left + (widths[i] ?? 0)) - Math.max(from, left);
      tab.toggleAttribute("data-out", part > 0 && part < SLIVER);
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: the open tab is brought in when it or its room changes, not when the row is scrolled by hand
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !over) return;
    const one = unit();
    const left = open.left * one;
    const right = left + open.width * one;
    if (left < el.scrollLeft + EDGE * one) el.scrollLeft = left - EDGE * one;
    else if (right > el.scrollLeft + el.clientWidth - EDGE * one)
      el.scrollLeft = right - el.clientWidth + EDGE * one;
  }, [front, over, wide, open.width]);
  useLayoutEffect(edges);
  useGhosts(row);

  // a window that is being resized takes its tabs along at once
  const drawn = useRef(wide);
  const still = drawn.current !== wide;
  useEffect(() => {
    drawn.current = wide;
  }, [wide]);
  // «⌄» goes with its list when the row has room again: the focus is not left on nothing
  useEffect(() => {
    if (!over) return;
    return () => {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body)
          document.getElementById(`tab-${tabs.get().front}`)?.focus({ preventScroll: true });
      });
    };
  }, [over]);

  function shut(i: number) {
    const tab = all[i];
    if (!tab) return;
    const now = new Map(all.map((other, n) => [other.id, widths[n] ?? 0]));
    const next = all[i + 1];
    if (next) now.set(next.id, widths[i] ?? 0);
    setHeld(now);
    closeTab(tab.id);
  }
  function onClick(e: MouseEvent, i: number) {
    const cross = e.target instanceof Element && e.target.closest(".ftab__x");
    const tab = all[i];
    if (cross) shut(i);
    else if (tab) tabs.show(tab.id);
  }
  function onKeyDown(e: KeyboardEvent, i: number) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const items = [...(row.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const to = (n: number) => items[(n + items.length) % items.length]?.focus();
    if (e.key === "ArrowLeft") to(i - 1);
    else if (e.key === "ArrowRight") to(i + 1);
    else if (e.key === "Home") to(0);
    else if (e.key === "End") to(-1);
    else if (e.key === "Delete" && all[i]) {
      // the keyboard stays in the strip while there is one
      const next = items[i + 1] ?? items[i - 1];
      if (next && i === at) keepFocusHere();
      next?.focus();
      closeTab(all[i].id);
    } else return;
    e.preventDefault();
  }

  return (
    <div
      className="bar__tabs"
      style={{ width: rem(seen + GAP + 32 + (over ? LIST : 0)) }}
      data-still={still || undefined}
      {...dragRegion}
    >
      <div
        ref={box}
        className="strip"
        style={{ width: rem(seen) }}
        onScroll={edges}
        onWheel={(e) => {
          if (e.deltaY && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
        onPointerLeave={() => setHeld(null)}
      >
        <div
          ref={row}
          role="tablist"
          aria-label={t("tabs.title")}
          className="strip__row"
          style={{ width: rem(total) }}
        >
          <i
            className="strip__ground"
            aria-hidden="true"
            style={{ width: rem(open.width), translate: rem(open.left) }}
          />
          {all.map((tab, i) => (
            <button
              key={tab.id}
              id={`tab-${tab.id}`}
              type="button"
              role="tab"
              className="ftab"
              tabIndex={i === at ? 0 : -1}
              aria-selected={i === at}
              aria-controls={i === at ? "page" : undefined}
              aria-label={tab.name ?? t("region.loading")}
              aria-description={said(troubled(tab) && t("tabs.waits"), !alone && t("tabs.delete_hint"))}
              data-tip=""
              data-alone={alone || undefined}
              style={{ width: rem(widths[i] ?? 0), translate: rem(lefts[i] ?? 0) }}
              // the focus goes to the page that opens, and stays where it is when a tab is closed
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => onClick(e, i)}
              onAuxClick={(e) => {
                if (e.button === 1) shut(i);
              }}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              <Name tab={tab} bad={troubled(tab)} />
              {!alone && (
                <span className="ftab__x" aria-hidden="true">
                  <Icon name="close" />
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
      <button
        type="button"
        className="iconbtn bar__plus"
        style={{ translate: rem(seen + GAP) }}
        aria-label={t("menu.new_tab")}
        data-tip={t("menu.new_tab")}
        aria-keyshortcuts={shortcuts.fresh.aria}
        onClick={newTab}
      >
        <Icon name="plus" />
      </button>
      {over && (
        <TabList className="iconbtn bar__all" label={t("tabs.title")} tip={t("tabs.title")}>
          <Icon name="down" />
        </TabList>
      )}
    </div>
  );
}

/** A closed tab fades where it stood while the others come together. */
function useGhosts(row: { readonly current: HTMLElement | null }) {
  const was = useRef(new Map<string, HTMLElement>());
  useLayoutEffect(() => {
    const list = row.current;
    if (!list) return;
    const now = new Map([...list.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => [el.id, el]));
    const moves = motion() !== "still" && !document.hidden && typeof list.animate === "function";
    for (const [id, el] of was.current) {
      if (now.has(id) || !moves) continue;
      const ghost = el.cloneNode(true) as HTMLElement;
      for (const name of ["id", "role", "data-tip", "aria-controls"]) ghost.removeAttribute(name);
      ghost.classList.add("ftab--ghost");
      ghost.inert = true;
      list.append(ghost);
      const gone = play(ghost, [{ opacity: 1 }, { opacity: 0 }], 100, "--mv-out");
      gone.onfinish = () => ghost.remove();
      gone.oncancel = () => ghost.remove();
    }
    was.current = now;
    // the first tabs are just there; from now on a new one grows out of its place
    list.dataset.live = "";
  });
}
