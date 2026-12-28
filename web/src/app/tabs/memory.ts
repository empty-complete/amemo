// What a page keeps for the way back to it, in its own step of the tab (store.ts): small values by name, its
// scroll and the place of the focus. Only the page in front is drawn: whatever it does not keep here is gone when
// it leaves.
import { type AnyRouter, type ParsedLocation, useRouter, useRouterState } from "@tanstack/react-router";
import { useCallback, useState, useSyncExternalStore } from "react";
import { comeFrom, fadeIn, riseIn } from "../../ui/motion/slide";
import { covered } from "../covered";
import { inApp } from "../shell/WindowControls";
import { type PlaceState, tabs } from "./store";

/** The step this page stands on. While the next page loads, the old one is still drawn, on its own step. */
export function usePagePlace(): PlaceState {
  const router = useRouter();
  const [place, setPlace] = useState(() => router.state.location.state);
  const now = useRouterState({ select: (s) => (s.status === "idle" ? s.location.state : undefined) });
  if (now && now.__TSR_key !== place.__TSR_key) setPlace(now);
  return place;
}

/** Like useState, for a small plain value (it is saved as JSON): ← and a restart bring it back with the page,
 * a new visit begins with first. The name is the page and the thing: «docs.filter». */
export function usePageMemory<T>(name: string, first: T): [T, (next: T) => void] {
  const router = useRouter();
  const place = usePagePlace();
  const recall = (at: PlaceState): T => {
    const kept = tabs.entry(at.__TSR_key)?.memory?.[name];
    return typeof kept === typeof first ? (kept as T) : first;
  };
  const [held, setHeld] = useState(() => ({ at: place, value: recall(place) }));
  if (held.at.__TSR_key !== place.__TSR_key) {
    // a rewritten address is the same visit, also under a history the tabs do not know (the tests)
    const same = !tabs.entry(place.__TSR_key) && tabs.stays(held.at, place);
    setHeld({ at: place, value: same ? held.value : recall(place) });
  }
  const set = useCallback(
    (next: T) => {
      setHeld({ at: place, value: next });
      // the address may be rewritten at this very moment: the step has its new key already, the page not yet
      const now = router.state.location.state;
      tabs.keep((tabs.stays(place, now) ? now : place).__TSR_key, { memory: { [name]: next } });
    },
    [router, place, name],
  );
  return [held.value, set];
}

/** The page may still be growing when one comes back to it: its place is looked for so long. */
const WAIT_MS = 1000;
const BY_HAND = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** On a narrow screen the document body scrolls instead of the pane; on the page of a record its text does, for the
 * place beside stands still. */
function scroller(): HTMLElement {
  const pane = document.querySelector<HTMLElement>("#main .rec__page") ?? document.getElementById("main");
  return pane && getComputedStyle(pane).overflowY !== "visible" ? pane : document.body;
}

/** While the place of the page is still looked for: gives it up. */
let waiting: (() => void) | null = null;

function keepScroll(key: string | undefined) {
  // not at its place yet: the one it came with stays
  if (!waiting) tabs.keep(key, { top: scroller().scrollTop });
}

function putBack(key: string | undefined) {
  waiting?.();
  let pane = scroller();
  const top = tabs.entry(key)?.top ?? 0;
  pane.scrollTop = top;
  let last = pane.scrollTop;
  if (last >= top - 1) return;
  const until = performance.now() + WAIT_MS;
  const look = () => {
    const now = scroller();
    if (now !== pane) {
      // the page came with a scroll of its own
      pane = now;
      last = pane.scrollTop;
    }
    const at = pane.scrollTop;
    // the page placed itself (a row of the search), or somebody moved it: theirs is the last word
    const moved = Math.abs(at - last) > 1 && at < pane.scrollHeight - pane.clientHeight - 1;
    if (moved || performance.now() > until) return stop();
    pane.scrollTop = top;
    last = pane.scrollTop;
    if (last >= top - 1) stop();
    else frame = requestAnimationFrame(look);
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const type of BY_HAND) window.removeEventListener(type, stop, true);
    waiting = null;
  };
  let frame = requestAnimationFrame(look);
  for (const type of BY_HAND) window.addEventListener(type, stop, { capture: true, passive: true });
  waiting = stop;
}

/** The place of the focus among the values of a page: the thing is found again by its address, or by its number
 * among those of its kind. */
const FOCUS = "page.focus";
type Spot = { css: string; n: number };

function keepFocus(key: string | undefined) {
  const main = document.getElementById("main");
  const el = document.activeElement;
  if (!main || !el || el === main || !main.contains(el)) return;
  const href = el.getAttribute("href");
  const css = href ? `a[href=${JSON.stringify(href)}]` : el.localName;
  const n = [...main.querySelectorAll(css)].indexOf(el);
  tabs.keep(key, { memory: { [FOCUS]: { css, n } satisfies Spot } });
}

/** The keys go on from the page that came: from where they stood in it, else from its heading. */
function putFocus(key: string | undefined) {
  const main = document.getElementById("main");
  if (!main) return;
  let spot = tabs.entry(key)?.memory?.[FOCUS] as Spot | undefined;
  const until = performance.now() + WAIT_MS;
  let given: Element | null = null;
  const look = () => {
    const now = document.activeElement;
    // the page took it for its own field, or somebody went on from there
    if (given ? now !== given && now !== document.body : main.contains(now)) return;
    const thing = spot && main.querySelectorAll<HTMLElement>(spot.css)[spot.n];
    const head = thing ?? main.querySelector<HTMLElement>("h1");
    if (head && !thing && !head.hasAttribute("tabindex")) head.tabIndex = -1;
    const next = head ?? main;
    if (next !== given) next.focus({ preventScroll: true });
    given = document.activeElement;
    // the thing there takes no focus now
    if (thing && given !== thing) {
      spot = undefined;
      return look();
    }
    // the page may still be growing
    if ((spot ? !thing : !head) && performance.now() < until) requestAnimationFrame(look);
  };
  look();
}

/** The next page that comes leaves the focus where it is: in the strip, where the tabs are closed one by one. */
let stays = false;
export const keepFocusHere = () => {
  stays = true;
};

let shown: string | undefined;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

/** The tab whose page is on the screen: it follows the front one together with its page. */
export const useShownTab = () => useSyncExternalStore(subscribe, () => shown ?? tabs.get().front);

/** Once, for the router of the application: every step gets its scroll back, a new one begins at the top. */
export function watchPages(router: AnyRouter) {
  let page: ParsedLocation | undefined;
  let tab: string | undefined;
  let map = false;
  router.subscribe("onBeforeNavigate", ({ fromLocation }) => {
    const key = fromLocation?.state.__TSR_key;
    keepScroll(key);
    if (inApp) keepFocus(key);
  });
  router.subscribe("onLoad", ({ toLocation }) => {
    shown = tabs.tabOf(toLocation.state.__TSR_key)?.id;
    for (const f of subs) f();
  });
  router.subscribe("onRendered", ({ toLocation }) => {
    const was = page;
    const key = toLocation.state.__TSR_key;
    const turned = inApp && !!tab && tab !== shown;
    // the field of the first page and the map have one address
    const other = map !== isMap();
    page = toLocation;
    tab = shown;
    map = isMap();
    // the same page under a rewritten address stays where it is
    if (was?.pathname === toLocation.pathname && tabs.stays(was.state, toLocation.state)) return;
    putBack(key);
    if (turned) return arrive(key);
    if (was && (other || was.pathname !== toLocation.pathname)) comes(was, toLocation);
    // ← in this tab: the row that was pressed, unless something else has the focus
    if (inApp && document.activeElement === document.body && tabs.entry(key)?.memory?.[FOCUS]) putFocus(key);
  });
  window.addEventListener("pagehide", () => {
    keepScroll(page?.state.__TSR_key);
    tabs.flush();
  });
}

const isRecord = (at: ParsedLocation) => at.pathname.includes("/atom/");

const isMap = () => !!document.querySelector("#main .home");

/** The next page of a tab comes where it stands: a record from the side it lies on (the next one from the right, the
 * one before from the left), any other rises a little. */
function comes(was: ParsedLocation, to: ParsedLocation) {
  const main = document.getElementById("main");
  const here = main?.querySelector<HTMLElement>(":scope > *");
  if (!main || !here) return;
  // the box of the map does not move, and what hangs at the window by itself would move along with the page
  if (here.querySelector(".home, .docs-notice")) return void fadeIn(here, 140);
  if (!isRecord(was) && !isRecord(to)) return void riseIn(here);
  const way = Math.sign(to.state.__TSR_index - was.state.__TSR_index);
  const run = way ? comeFrom(here, way * 14, 300) : null;
  if (!run) return;
  // no bar to scroll comes for the few pixels past the edge
  main.style.overflowX = "clip";
  const end = () => {
    main.style.overflowX = "";
  };
  run.onfinish = end;
  run.oncancel = end;
}

/** Another tab is in front. What lies over the page (a window, the list of tabs) keeps the focus. */
function arrive(key: string | undefined) {
  fadeIn(document.querySelector<HTMLElement>("#main > *"), 140);
  const held = stays || covered() || !!document.activeElement?.closest('[role="menu"]');
  stays = false;
  if (!held) putFocus(key);
}
