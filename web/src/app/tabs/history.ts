// The way the router walks. In the program it is the way of the front tab, and the window keeps one entry, a
// mirror of the open page. A browser keeps its own history with its own buttons, and the store follows it.
import {
  createBrowserHistory,
  createHistory,
  createMemoryHistory,
  type HistoryLocation,
  type RouterHistory,
} from "@tanstack/react-router";
import { covered } from "../covered";
import { inApp } from "../shell/WindowControls";
import { shortcuts } from "../shortcuts";
import { HOME, type PlaceState, pageOf, type Tabs, tabs } from "./store";

/** The library keeps its reading of an address to itself; its history in memory lends it. */
const parse = (href: string, state: PlaceState): HistoryLocation => ({
  ...createMemoryHistory({ initialEntries: [href] }).location,
  state,
});

/** The program: every tab has a way of its own, the router walks the one in front. */
export function tabHistory(tabs: Tabs): RouterHistory {
  const place = () => {
    const tab = tabs.front();
    const { href, state } = pageOf(tab);
    // the number is the place in this tab: it stays right when the beginning of a long way is cut off
    return { href, state: { ...state, __TSR_index: tab.index } };
  };
  const mirror = () => window.history.replaceState(place().state, "", place().href);

  // What stands after # is for its reader at the start (the language of the setup, the code of an
  // invitation): it stays in the address for them and is no part of the way.
  const { pathname, search, hash } = window.location;
  tabs.start(pathname + search);
  mirror();
  if (hash) window.history.replaceState(window.history.state, "", hash);

  const go = (n: number) => {
    tabs.step(n);
    mirror();
  };
  const history = createHistory({
    getLocation: () => parse(place().href, place().state),
    getLength: () => tabs.front().entries.length,
    pushState: (href, state) => {
      tabs.push(href, state);
      mirror();
    },
    replaceState: (href, state) => {
      tabs.replace(href, state);
      mirror();
    },
    back: () => go(-1),
    forward: () => go(1),
    go,
    createHref: createMemoryHistory({ initialEntries: [HOME] }).createHref,
  });
  tabs.whenFront(() => {
    mirror();
    history.notify({ type: "GO", index: 0 });
  });
  return history;
}

/** A browser: its history and its buttons as ever, one tab here for one tab there. */
export function browserHistory(tabs: Tabs): RouterHistory {
  const history = createBrowserHistory();
  const address = ({ pathname, search }: HistoryLocation) => pathname + search;
  tabs.start(address(history.location), history.location.state);
  history.subscribe(({ location, action }) => tabs.follow(address(location), location.state, action.type));
  return history;
}

/** Once, before the router is made. */
export const openHistory = () => (inApp ? tabHistory(tabs) : browserHistory(tabs));

/** Alt+←, Alt+→ and the side buttons of the mouse, as ever. The window has one entry: its own «back» would
 * leave amemo for the page of the setup. So they are always taken from it, also when there is nowhere to go;
 * under a window (find, settings) the page stays where it is. */
export function watchBack(history: RouterHistory) {
  if (!inApp) return;
  const walk = (event: Event, back: boolean) => {
    event.preventDefault();
    if (covered()) return;
    if (back) history.back();
    else history.forward();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const back = event.key === "BrowserBack" || (event.altKey && event.key === shortcuts.back.code);
    if (back || event.key === "BrowserForward" || (event.altKey && event.key === shortcuts.forward.code))
      walk(event, back);
  };
  // a window over the page may keep its keys to itself (the quick note does): there they are taken before it
  const onOver = (event: KeyboardEvent) => covered() && onKey(event);
  const side = (event: MouseEvent) => event.button === 3 || event.button === 4;
  const onDown = (event: MouseEvent) => side(event) && event.preventDefault();
  const onUp = (event: MouseEvent) => side(event) && walk(event, event.button === 3);
  window.addEventListener("keydown", onOver, true);
  window.addEventListener("keydown", onKey);
  window.addEventListener("mousedown", onDown, true);
  window.addEventListener("mouseup", onUp, true);
  return () => {
    window.removeEventListener("keydown", onOver, true);
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("mousedown", onDown, true);
    window.removeEventListener("mouseup", onUp, true);
  };
}
