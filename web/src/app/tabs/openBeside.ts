// A press that means «beside», on any link to a page of amemo: with Ctrl and with the middle button a tab behind this
// one, with Ctrl+Shift one in front. One listener for the whole program: rows, menus and texts hold plain links and know
// nothing of tabs. A browser does the same with tabs of its own.
import type { RouterHistory } from "@tanstack/react-router";
import type { IconName } from "../../ui/icons";
import { inApp } from "../shell/WindowControls";
import { openBeside } from "./deeds";
import { markAt } from "./names";

/** The address of a link that leads to a page of amemo. A file, a page of the web and a place on this page do not. */
function pageAt(link: HTMLAnchorElement): string | null {
  if (link.hasAttribute("download") || link.getAttribute("href")?.startsWith("#")) return null;
  if (link.target && link.target !== "_self") return null;
  const { origin, pathname, search, hash } = new URL(link.href);
  return origin === window.location.origin && /^\/ui(\/|$)/.test(pathname) ? pathname + search + hash : null;
}

/** The page of a link beside this one: for a press, and for the menu of the row the link stands in. */
export function linkBeside(link: Element, go = false) {
  if (!(link instanceof HTMLAnchorElement)) return false;
  const href = pageAt(link);
  if (!href) return false;
  // of a row its title, without the kind, the place, the number and the time that stand beside it
  const title = link.querySelector("[data-name], .rowgrid__title, .ttl") ?? link;
  const name = link.dataset.title ?? title.textContent?.trim();
  const mark = (link.dataset.mark as IconName | undefined) ?? markAt(href);
  openBeside(href, { go, name: name || undefined, mark });
  return true;
}

const linkOf = (event: MouseEvent) => {
  const el = event.target;
  return el instanceof Element && !event.defaultPrevented ? el.closest<HTMLAnchorElement>("a[href]") : null;
};

export function watchLinks(history: RouterHistory) {
  if (!inApp) return;
  const onClick = (event: MouseEvent) => {
    const ctrl = event.ctrlKey || event.metaKey;
    // a plain press is the router's
    if (!ctrl && !event.shiftKey && !event.altKey) return;
    const link = linkOf(event);
    const href = link && pageAt(link);
    if (!href) return;
    event.preventDefault();
    if (ctrl) linkBeside(link, event.shiftKey);
    // with Shift or Alt the window would open one more of its own, or save the page as a file
    else history.push(href);
  };
  const onAux = (event: MouseEvent) => {
    const link = event.button === 1 ? linkOf(event) : null;
    if (link && linkBeside(link)) event.preventDefault();
  };
  // the middle button would begin to scroll the page by hand
  const onDown = (event: MouseEvent) => {
    const link = event.button === 1 ? linkOf(event) : null;
    if (link && pageAt(link)) event.preventDefault();
  };
  document.addEventListener("click", onClick);
  document.addEventListener("auxclick", onAux);
  document.addEventListener("mousedown", onDown);
  return () => {
    document.removeEventListener("click", onClick);
    document.removeEventListener("auxclick", onAux);
    document.removeEventListener("mousedown", onDown);
  };
}
