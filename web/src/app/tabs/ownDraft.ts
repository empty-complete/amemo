// The text of a new record behind an address. Each «Новая запись» has a draft of its own (?draft=), so two of them, in
// two tabs or one after another, do not write over each other. What was left unfinished for the same place comes first,
// while no page shows it: nothing else would ask about it.
import {
  draftKey,
  draftsBeside,
  hasText,
  loadDraft,
  newDraftId,
  ownDraftKey,
} from "../../features/write/drafts";
import { parseSearch } from "../search-url";
import { pageOf, tabs } from "./store";

type Begun = { draft?: string; answers?: string; related?: string; about?: string };

export const draftKeyAt = ({ draft, answers, related, about }: Begun) =>
  draft ? ownDraftKey(draft) : draftKey("new", answers ?? related ?? about ?? null);

/** The texts that stand on a page: in the other tabs, and in this one before the press. */
function shown() {
  const { tabs: all, front } = tabs.get();
  const pages = all.map((tab) => (tab.id === front ? tab.entries[tab.index - 1] : pageOf(tab)));
  return pages.flatMap((page) => {
    const { pathname, search } = new URL(page?.href ?? "", "http://amemo");
    return pathname === "/ui/new" ? [draftKeyAt(parseSearch(search) as Begun)] : [];
  });
}

/** The draft for an address that names none; nothing: the text of the place itself goes on. */
export function draftFor(begun: Begun): string | undefined {
  const taken = shown();
  const place = draftKeyAt(begun);
  if (!taken.includes(place) && hasText(loadDraft(place))) return undefined;
  const left = draftsBeside(place).find(
    ({ id, draft }) => hasText(draft) && !taken.includes(ownDraftKey(id)),
  );
  return left?.id ?? newDraftId();
}
