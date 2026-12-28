// Opens the text of a new record beside the one it was begun from, or its record once it is written: the tab that
// shows it, or a new one. One put away in «Черновики» comes back first. And the way back to the text it was begun from.
import type { AnyRouter } from "@tanstack/react-router";
import { inApp } from "../../app/shell/WindowControls";
import { closeTab } from "../../app/tabs/deeds";
import { textAt } from "../../app/tabs/ownDraft";
import { pageOf, tabs } from "../../app/tabs/store";
import { bring } from "../drafts/deeds";
import { goOn } from "../drafts/waiting";
import { beside, toMain } from "../find/go";
import { recordPath } from "../record/ref";
import { nameOf } from "../team-work/deviation";
import { laidAside, laidDown } from "./asked";
import { EDIT, keysOf, loadDraft, NEW, refOf } from "./drafts";

/** false: there is neither. */
export function openText(router: AnyRouter, key: string): boolean {
  const aside = loadDraft(key) ? undefined : laidAside(key);
  if (aside) bring(aside);
  const draft = loadDraft(key);
  const made = laidDown(key)?.ref ?? draft?.session?.made;
  if (made) {
    beside(router, recordPath(made), { go: true });
    return true;
  }
  if (!draft) return false;
  const place = goOn({ key });
  if (!("search" in place)) return false;
  // its address may have changed since: with another kind it has another form
  const there = inApp && tabs.get().tabs.find((tab) => textAt(pageOf(tab)) === key);
  if (there) {
    tabs.show(there.id);
    toMain();
    return true;
  }
  const crystal = place.search.crystal ?? draft.wanted?.crystal;
  const page = { to: "/new", search: { ...place.search, crystal } };
  beside(router, page, { go: true, name: nameOf(draft), mark: "note" });
  return true;
}

/** The tab in front, of the record typed under this key, closes, and the one of the text whose field waits for it comes
 * to the front, whatever was looked at meanwhile. No tab shows that text: the one seen last does. */
export function backToAsking(key: string) {
  const { tabs: row, front } = tabs.get();
  const asks = (text: string) => loadDraft(text)?.asked?.some((a) => a.key === key);
  const pages = [...keysOf(EDIT), ...keysOf(NEW)].filter(asks).map((text) => refOf(text) || text);
  const there = row.find((tab) => pages.includes(textAt(pageOf(tab)) ?? ""));
  if (there) tabs.show(there.id);
  closeTab(front);
}
