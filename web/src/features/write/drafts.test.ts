import { act, renderHook } from "@testing-library/react";
import {
  draftKey,
  draftMark,
  draftsBeside,
  dropDraft,
  leftDrafts,
  loadDraft,
  ownDraftKey,
  saveDraft,
  useWaiting,
} from "./drafts";
import type { Draft } from "./proposal";

const text = (label: string): Draft => ({
  kind: "note",
  target: "atom",
  label,
  summary: "",
  body: "",
  values: {},
  extra: [],
  sources: [],
});

test("the draft that was sent goes, a newer text under the same key stays (read-21 editor-5)", () => {
  const key = draftKey("edit", "atm:1");
  saveDraft(key, text("первый"));
  const sent = draftMark(key);
  saveDraft(key, text("второй"));
  dropDraft(key, sent);
  expect(loadDraft(key)?.label).toBe("второй");
  dropDraft(key, draftMark(key));
  expect(loadDraft(key)).toBeNull();
});

test("a text the full storage did not take lives in this window, and goes there once there is room", () => {
  const key = draftKey("new", null);
  saveDraft(key, text("старый"));
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  saveDraft(key, text("первый"));
  const sent = draftMark(key);
  saveDraft(key, text("второй"));
  dropDraft(key, sent);
  const id = "aa";
  saveDraft(ownDraftKey(id), { ...text("первый"), beside: key });
  full.mockRestore();
  expect(loadDraft(key)?.label).toBe("второй");
  expect(draftsBeside(key).map((d) => [d.id, d.draft.label])).toEqual([[id, "первый"]]);
  expect(leftDrafts().map((d) => d.name)).toEqual(["второй", "первый"]);
  saveDraft(key, text("третий"));
  expect(window.localStorage.getItem(key)).toBe(draftMark(key));
  expect(loadDraft(key)?.label).toBe("третий");
  dropDraft(key);
  dropDraft(ownDraftKey(id));
  expect(leftDrafts()).toEqual([]);
});

test("the page of a record hears that a text waits, not each letter of it", () => {
  const key = draftKey("edit", "atm:1");
  let drawn = 0;
  const { result } = renderHook(() => {
    drawn += 1;
    return useWaiting(key);
  });
  expect(result.current).toBe(false);
  act(() => saveDraft(key, text("М")));
  expect(result.current).toBe(true);
  const before = drawn;
  act(() => saveDraft(key, text("Ма")));
  act(() => saveDraft(key, text("Мачта")));
  expect(drawn).toBe(before);
  act(() => dropDraft(key));
  expect(result.current).toBe(false);
});
