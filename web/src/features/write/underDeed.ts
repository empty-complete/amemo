// A deed over a version puts another text in the place of the one on the page (FINAL 6.6). What was typed over that one
// and not sent stays where it lies, and waits to be joined; the deed taken back gives it back its former state.
import type { QueryClient } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { same } from "../live/fields";
import { readRecord } from "./afterOwnSaves";
import { authorOf, editKeyOf, loadDraft, saveDraft } from "./drafts";
import type { SessionState } from "./session";

/** The service has it, or it goes on in the room of a shared text: a deed does not touch it. */
const ELSEWHERE = new Set<SessionState>(["written", "shared"]);
/** These wait for a press already; any other would be sent by itself, over the text just put there. */
const WAITS = new Set<SessionState>(["held", "refused", "apart"]);

/** The deed has put its text in the record. The answer is for its «Отменить», once the service has taken it back. */
export function underDeed(qc: QueryClient, ref: string): () => Promise<void> {
  const me = qc.getQueryData(q.session().queryKey);
  const key = editKeyOf(ref, me ? authorOf(me) || null : null);
  const left = loadDraft(key);
  const was = left?.session;
  if (!left || !was || ELSEWHERE.has(was.state)) return async () => {};
  saveDraft(key, {
    ...left,
    session: { ...was, state: WAITS.has(was.state) ? was.state : "apart", replaced: true },
  });
  return async () => {
    const from = left.revision;
    // the text of before is written anew: another revision with the same words
    const [now, base] = await Promise.all([
      readRecord(qc, ref).catch(() => null),
      from ? qc.fetchQuery({ ...q.recordAt(ref, from), retry: false }).catch(() => null) : null,
    ]);
    const typed = loadDraft(key);
    const its = typed?.session;
    // joined, sent or put aside meanwhile
    if (!typed || its?.id !== was.id || ELSEWHERE.has(its.state)) return;
    const { replaced: _put, ...session } = its;
    const back = now && base && typed.revision === from && same(now.payload, base.payload);
    saveDraft(key, {
      ...typed,
      ...(back ? { revision: now.revision } : {}),
      session: {
        ...session,
        // letters typed since have a state of their own
        state: its.n === was.n ? was.state : its.state,
        ...(back ? { base: { id: now.revision_id ?? "", n: now.revision } } : {}),
      },
    });
  };
}
