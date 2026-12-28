// «Сохранить у себя»: a text typed over a record that takes none of this person any more becomes a record of their own
// (useOwnVersion.tsx). Here is what goes into it, and what is left at the place of the text.
import type { QueryClient } from "@tanstack/react-query";
import { draftMark, dropDraft, loadDraft, newDraftId, saveDraft } from "../write/drafts";
import { storedTags, tagsOf } from "../write/pack";
import { type Draft, typedBeside } from "../write/proposal";
import { asideOf, asRead, type Session, setAside } from "../write/session";
import { poolSpelling } from "../write/tagPool";

/** The whole typed text. The #tags written in it go into the field, as a save puts them there. */
export async function wholeOf(qc: QueryClient, typed: Draft, base?: Record<string, unknown>): Promise<Draft> {
  const text = asRead(typed) ?? typed;
  const found = tagsOf(text, storedTags(base));
  const tags = found.length ? await poolSpelling(qc, found).catch(() => found) : null;
  return tags ? { ...text, values: { ...text.values, tags } } : text;
}

/** The own record has it all: it goes from its place. The answer puts it back there. */
export function taken(key: string): () => void {
  const left = loadDraft(key);
  const mark = draftMark(key);
  // but not an «Исходник» that cannot be read, nor what stands beside the text: that is kept in «Черновики»
  const aside = left && (!asRead(left) || typedBeside(left)) ? setAside(key, mark, "other") : null;
  if (!aside) dropDraft(key, mark);
  return () => {
    const session: Session | undefined = left?.session && { ...left.session, state: "held" };
    if (!left || aside?.()) return;
    if (draftMark(key) === null) return saveDraft(key, { ...left, session });
    // another was typed there meanwhile: this one lies beside it
    const kept = { as: "other", at: Date.now() } as const;
    if (!aside) saveDraft(asideOf(key, newDraftId()), { ...left, session, kept });
  };
}
