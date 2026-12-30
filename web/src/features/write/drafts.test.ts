import { act, renderHook, waitFor } from "@testing-library/react";
import { useWaitingTexts } from "../drafts/waiting";
import { nameOf } from "../team-work/deviation";
import {
  draftKey,
  draftMark,
  draftsBeside,
  dropDraft,
  hasText,
  leftDrafts,
  loadDraft,
  ownDraftKey,
  saveDraft,
  useWaiting,
  withStart,
} from "./drafts";
import { type Draft, toProposal } from "./proposal";
import { touch } from "./session";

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

const decision = {
  body: "wanted" as const,
  start: { ru: "## Решили\r\n\r\n## Отклонили\r\n", en: "## Decided\n\n## Refused\n" },
};
const begun = () => withStart(text(""), decision, "ru");

test("the starting text of a kind is a text once a line of it is gone, moved or repeated", () => {
  const d = begun();
  expect(d.body).toBe("## Решили\n\n## Отклонили\n");
  expect(hasText(d)).toBe(false);
  expect(hasText({ ...d, body: "" })).toBe(false);
  const changed = ["## Решили\n", "## Отклонили\n\n## Решили\n", "## Решили\n## Решили\n\n## Отклонили\n"];
  for (const body of changed) expect(hasText({ ...d, body })).toBe(true);
  expect(JSON.stringify(toProposal({ ...d, label: "Мачта" }, undefined))).not.toContain("start");
});

test("the text of another kind or language takes the place of an untouched one alone", () => {
  const lesson = { body: "wanted" as const, start: { en: "## Learned\n" } };
  const d = begun();
  expect(withStart(d, decision, "en").body).toBe("## Decided\n\n## Refused\n");
  expect(withStart(d, lesson, "ru").body).toBe("## Learned\n"); // there is no other
  expect(withStart(d, { ...lesson, body: "none" }, "ru").body).toBe("");
  expect(withStart({ ...d, body: "" }, lesson, "ru").body).toBe("## Learned\n");
  const typed = { ...d, body: `${d.body}Трос М-2` };
  expect(withStart(typed, lesson, "ru")).toBe(typed);
  const session = touch(undefined, { by: "", crystal: null, base: null });
  const source = { ...d, session: { ...session, source: "---\nkind: decision\n---\n# Мачта" } };
  expect(withStart(source, lesson, "ru")).toBe(source);
});

test("a new record is called by the typed words, by its headings when nothing else is left", () => {
  const d = begun();
  expect(nameOf({ ...d, body: "## Решили\nСменить трос. До зимы.\n## Отклонили\n" })).toBe("Сменить трос");
  expect(nameOf({ ...d, body: "## Отклонили\n" })).toBe("Отклонили");
  expect(nameOf({ ...d, label: "Мачта", body: "## Решили\nСменить трос" })).toBe("Мачта");
});

test("a window closed over a starting text alone leaves nothing to look for", async () => {
  const session = { ...touch(undefined, { by: "", crystal: null, base: null }), hand: "gone", at: 1 };
  const [bare, typed] = [ownDraftKey("aa"), ownDraftKey("bb")];
  saveDraft(bare, { ...begun(), values: { about: ["atm:1"] }, session });
  saveDraft(typed, { ...begun(), body: "## Решили\nСменить трос", session });
  expect(leftDrafts().map((d) => d.key)).toEqual([typed]);
  const { result, unmount } = renderHook(() => useWaitingTexts("", true));
  await waitFor(() => expect(result.current.map((x) => [x.key, x.title])).toEqual([[typed, "Сменить трос"]]));
  unmount();
  for (const key of [bare, typed]) dropDraft(key);
});
