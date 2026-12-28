// What a key, a menu and a press do with the tabs. Each tells it in words too: a reader does not see the strip.
import type { IconName } from "../../ui/icons";
import { lightUp } from "../../ui/motion/light";
import { findWindow } from "../shell/find";
import { inApp } from "../shell/WindowControls";
import { say } from "./said";
import { tabs } from "./store";

const byId = (id: string) => tabs.get().tabs.find((tab) => tab.id === id);
/** The tab in the strip, or the one button that stands for all of them in a narrow window. */
export const tabEl = (id: string) =>
  document.getElementById(`tab-${id}`) ?? document.querySelector<HTMLElement>(".bar__one");

/** «+», Ctrl+T: the search window, and what is found there opens in a new tab. An empty tab never exists. */
export const newTab = () => findWindow.openBeside();

/** × and Ctrl+W. «Запись» alone stays, and so does the window. */
export function closeTab(id = tabs.get().front) {
  const tab = byId(id);
  tabs.close(id);
  if (tab && !byId(id)) say("tabs.said_closed", tab.name ?? "");
}

export function reopenTab() {
  const names = tabs.reopen().flatMap((tab) => tab.name ?? []);
  if (names.length) say("tabs.said_back", names.join(", "));
}

/** Ctrl+Tab and Ctrl+Shift+Tab: from the last one to the first. */
export function nextTab(by: 1 | -1) {
  const { tabs: all, front } = tabs.get();
  const next = all[(all.findIndex((tab) => tab.id === front) + by + all.length) % all.length];
  if (next) tabs.show(next.id);
}

/** Ctrl+1 … 8 by place, Ctrl+9 the last. */
export function tabAt(n: number) {
  const all = tabs.get().tabs;
  const tab = n === 9 ? all.at(-1) : all[n - 1];
  if (tab) tabs.show(tab.id);
}

/** A page beside this one; go: and at once to it. A page another tab shows is not opened twice: that tab lights up. */
export function openBeside(
  href: string,
  { go, name, mark }: { go?: boolean; name?: string; mark?: IconName },
) {
  if (!inApp) return void window.open(href, "_blank", "noopener");
  const { id, made } = tabs.open(href, { go, name, mark });
  say(made ? "tabs.said_opened" : "tabs.said_there", byId(id)?.name ?? name ?? "");
  if (made || go) return;
  const el = tabEl(id);
  el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  lightUp(el);
}
