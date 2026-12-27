import { draftKey, draftMark, dropDraft, loadDraft, saveDraft } from "./drafts";
import type { Draft } from "./proposal";

const text = (title: string) => ({ title }) as Draft;

test("the draft that was sent goes, a newer text under the same key stays (read-21 editor-5)", () => {
  const key = draftKey("edit", "atm:1");
  saveDraft(key, text("первый"));
  const sent = draftMark(key);
  saveDraft(key, text("второй"));
  dropDraft(key, sent);
  expect(loadDraft(key)?.title).toBe("второй");
  dropDraft(key, draftMark(key));
  expect(loadDraft(key)).toBeNull();
});
