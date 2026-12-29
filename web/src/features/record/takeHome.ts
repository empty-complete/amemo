// «Сохранить у себя»: a text typed over a record that takes none of this person any more becomes a record of their own
// (useOwnVersion.tsx). Here is what goes into it, and what is left at the place of the text.
import type { QueryClient } from "@tanstack/react-query";
import { cameOf, cameTo, noLink, sourceFields, takeAway, withAsked, withRef } from "../write/asked";
import { draftMark, dropDraft, loadDraft, newDraftId, saveDraft } from "../write/drafts";
import { hurry } from "../write/land";
import { storedTags, tagsOf } from "../write/pack";
import { type Asked, type Draft, type Template, typedBeside } from "../write/proposal";
import { asideOf, asRead, type Session, setAside } from "../write/session";
import { remark } from "../write/submitQueue";
import { poolSpelling } from "../write/tagPool";

/** The text with the records begun from its fields, as a text that ends takes them (land.ts). asked: the fields left
 * without theirs. */
async function withCome(qc: QueryClient, text: Draft): Promise<Draft> {
  if (!text.asked?.length) return text;
  const by = text.session?.by ?? "";
  const all = await Promise.all(
    text.asked.map(async (a) => ({ a, came: await cameTo(a.key, by, () => hurry(qc, a.key)) })),
  );
  const waits: Asked[] = [];
  let next = text;
  for (const { a, came } of all) {
    if (came.is === "made") next = withRef(next, a.at, came.ref);
    else if (came.is !== "gone") waits.push(a);
  }
  return withAsked(next, waits);
}

/** The whole typed text. The #tags written in it go into the field, as a save puts them there. */
export async function wholeOf(
  qc: QueryClient,
  typed: Draft,
  forms: Template[] | undefined,
  base?: Record<string, unknown>,
): Promise<Draft> {
  const read = sourceFields(typed, asRead(typed) ?? typed, forms, remark);
  const text = await withCome(qc, read);
  const found = tagsOf(text, storedTags(base));
  const tags = found.length ? await poolSpelling(qc, found).catch(() => found) : null;
  return tags ? { ...text, values: { ...text.values, tags } } : text;
}

/** The own record holds the text and its fields: not an «Исходник» that cannot be read, nor what stands beside the text
 * or was picked as a link. */
const holdsAll = (left: Draft, whole: Draft) => {
  if (!asRead(left) || whole.asked?.length || typedBeside(left)) return false;
  return !Object.values(whole.links ?? {}).some((refs) => refs.length > 0);
};

/** The own record has it: it goes from its place. whole: what went into that one (wholeOf). What it has no place for is
 * kept in «Черновики» with the text. The answer puts the text back there. */
export function taken(key: string, whole: Draft | null): () => void {
  const left = loadDraft(key);
  const mark = draftMark(key);
  const aside = left && !holdsAll(left, whole ?? left) ? setAside(key, mark, "other") : null;
  let former = left;
  for (const a of whole?.asked ?? []) remark(noLink(a));
  if (left && !aside) {
    // Undo restores the original fields, including those the kind in the source could not take.
    const waits: Asked[] = [];
    let next = left;
    for (const a of left.asked ?? []) {
      const now = cameOf(a.key, left.session?.by ?? "");
      if (now?.is !== "made") waits.push(a);
      else {
        next = withRef(next, a.at, now.ref);
        takeAway(a.key);
      }
    }
    former = withAsked(next, waits);
  }
  if (!aside) dropDraft(key, mark);
  return () => {
    const session: Session | undefined = left?.session && { ...left.session, state: "held" };
    if (!former || aside?.()) return;
    if (draftMark(key) === null) return saveDraft(key, { ...former, session });
    // another was typed there meanwhile: this one lies beside it
    const kept = { as: "other", at: Date.now() } as const;
    if (!aside) saveDraft(asideOf(key, newDraftId()), { ...former, session, kept });
  };
}
