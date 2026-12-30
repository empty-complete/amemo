// Where a row leads. In the program every page has its tab: a page another tab shows comes to the front instead of
// being opened twice. A browser has tabs of its own: there one is opened beside, and nobody knows what they show.
import type { AnyRouter } from "@tanstack/react-router";
import { inApp } from "../../app/shell/WindowControls";
import { openBeside } from "../../app/tabs/deeds";
import { pageOf, tabs } from "../../app/tabs/store";
import type { IconName } from "../../ui/icons";

export interface Page {
  to: string;
  params?: Record<string, string>;
  search?: Record<string, unknown>;
}

const hrefOf = (router: AnyRouter, { to, params, search }: Page): string =>
  router.buildLocation({ to, params, search: search ?? {} } as never).publicHref;

/** A record is the same page however it is looked at; a list is its whole address. */
function placeOf(href: string) {
  const url = new URL(href, "http://amemo");
  return /\/(atom|object)\//.test(url.pathname) ? url.pathname : url.pathname + url.search;
}

/** The tab behind the front one that shows this page. */
export function tabWith(router: AnyRouter, page: Page) {
  if (!inApp) return undefined;
  const { tabs: all, front } = tabs.get();
  const place = placeOf(hrefOf(router, page));
  return all.find((tab) => tab.id !== front && placeOf(pageOf(tab).href) === place);
}

/** After a page was opened by a key, the reader and the keys go on from the page. */
export function toMain() {
  const main = document.getElementById("main");
  if (!main) return;
  if (!main.hasAttribute("tabindex")) {
    main.tabIndex = -1;
    main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
  }
  main.focus({ preventScroll: true });
}

export function reach(router: AnyRouter, page: Page) {
  const there = tabWith(router, page);
  if (there) tabs.show(there.id);
  else void router.navigate({ ...page, search: page.search ?? {} } as never);
  toMain();
}

/** go: to that tab at once; a browser always goes to it. One with the page under another address is its tab too. */
export function beside(router: AnyRouter, page: Page, { go, name, mark }: Opened) {
  const there = tabWith(router, page);
  openBeside(there ? pageOf(there).href : hrefOf(router, page), { go, name, mark });
  if (go && inApp) toMain();
}
type Opened = { go: boolean; name?: string; mark?: IconName };
