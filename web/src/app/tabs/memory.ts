// What a page keeps for the way back to it, in its own step of the tab (store.ts): small values by name, and
// its scroll. Only the page in front is drawn: whatever it does not keep here is gone when it leaves.
import { type AnyRouter, type ParsedLocation, useRouter, useRouterState } from "@tanstack/react-router";
import { useCallback, useState, useSyncExternalStore } from "react";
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
  router.subscribe("onBeforeNavigate", ({ fromLocation }) => keepScroll(fromLocation?.state.__TSR_key));
  router.subscribe("onLoad", ({ toLocation }) => {
    shown = tabs.tabOf(toLocation.state.__TSR_key)?.id;
    for (const f of subs) f();
  });
  router.subscribe("onRendered", ({ toLocation }) => {
    const was = page;
    page = toLocation;
    // the same page under a rewritten address stays where it is
    if (was?.pathname === toLocation.pathname && tabs.stays(was.state, toLocation.state)) return;
    putBack(toLocation.state.__TSR_key);
  });
  window.addEventListener("pagehide", () => {
    keepScroll(page?.state.__TSR_key);
    tabs.flush();
  });
}
