// «Новая запись: „…“»: a draft that has its title already. The page of results makes one too, without the window.
import { newDraftId, ownDraftKey, saveDraft } from "../write/drafts";
import { emptyDraft } from "../write/proposal";
import type { Page } from "./go";

export function draftPage(label: string): Page {
  const id = newDraftId();
  saveDraft(ownDraftKey(id), { ...emptyDraft("note"), label });
  // /new keeps the previous crystal by default. A search filter is no choice of where to write.
  return { to: "/new", search: { draft: id, crystal: undefined } };
}
