// The text of a new record behind an address. Each «Новая запись» has a draft of its own (?draft=), so two of them, in
// two tabs, two windows or one after another, do not write over each other. What 0.1.0a19 left unfinished for the same
// place comes first, while no page shows it: a later text ends with its page, or waits in «Черновики».
import {
  draftKey,
  draftsBeside,
  hasText,
  loadDraft,
  NEW,
  newDraftId,
  ownDraftKey,
} from "../../features/write/drafts";
import type { Draft } from "../../features/write/proposal";
import { parseSearch } from "../search-url";
import { type Entry, pageOf, tabs } from "./store";

type Begun = { draft?: string; answers?: string; was?: string; related?: string; about?: string };

export const draftKeyAt = ({ draft, answers, was, related, about }: Begun) =>
  draft ? ownDraftKey(draft) : draftKey("new", answers ?? was ?? related ?? about ?? null);

/** What the text of a page goes by: the key of a new one, or the record it is typed over. */
export function textAt(page: Entry | undefined): string | null {
  const { pathname, search } = new URL(page?.href ?? "", "http://amemo");
  if (pathname === "/ui/new") return draftKeyAt(parseSearch(search) as Begun);
  const [, , place, ref] = pathname.split("/");
  return place === "atom" && ref ? decodeURIComponent(ref) : null;
}
const keysAt = (pages: (Entry | undefined)[]) =>
  pages.map(textAt).filter((key): key is string => !!key?.startsWith(NEW));

/** The texts that stand on a page: in the other tabs, and in this one before the press. */
function shown() {
  const { tabs: all, front } = tabs.get();
  return keysAt(all.map((tab) => (tab.id === front ? tab.entries[tab.index - 1] : pageOf(tab))));
}

/** The texts of new records whose pages the tabs of this window hold. */
export const onTabs = () => keysAt(tabs.get().tabs.map(pageOf));

const unfinished = (draft: Draft | null) => hasText(draft) && !draft?.session;

/** The draft for an address that names none; nothing: the text of the place itself goes on. */
export function draftFor(begun: Begun): string | undefined {
  const taken = shown();
  const place = draftKeyAt(begun);
  if (!taken.includes(place) && unfinished(loadDraft(place))) return undefined;
  const left = draftsBeside(place).find(
    ({ id, draft }) => unfinished(draft) && !taken.includes(ownDraftKey(id)),
  );
  return left?.id ?? newDraftId();
}
